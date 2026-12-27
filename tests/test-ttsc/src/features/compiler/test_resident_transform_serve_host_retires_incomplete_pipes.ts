import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { Writable } from "node:stream";
import { setImmediate } from "node:timers/promises";

import { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";
import { authorTransformServe } from "../../internal/authorTransformServe";

/**
 * Verifies that an incomplete frame releases the worker and that a complete
 * final pair stays usable after its host retires (#3232).
 *
 * 1. Close either output before its frame, while busy and while idle.
 * 2. Fail during encoding or writing and let a host ignore termination.
 * 3. Finish one frame first and supply its peer late or never.
 * 4. Ask the registry to replace a host after its final answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The real client and registry receive stream events, write requests and signal an in-memory process. The case checks settlement, handle ownership and the next host.
 * @evidence contracts/testing.md#independent-expectations Both nonce markers are necessary and sufficient for a final answer. A retired process owns no later request.
 * @evidence contracts/testing.md#distinguishing-cases Unframed EOF, a close without EOF and a synchronous throw yield. A framed EOF permits its peer to finish within the drain period. An ignored signal requires escalation.
 * @evidence contracts/testing.md#execution-ownership AuthoredHostProcess supplies local pipes. The unit guard expires the two grace periods without a real host or elapsed-time wait.
 */
export async function test_resident_transform_serve_host_retires_incomplete_pipes(): Promise<void> {
  const cwd = TestProject.tmpdir("ttsc-final-frame-");
  const binary = path.join(cwd, "host.cjs");
  fs.writeFileSync(binary, "host");
  const props = { binary, cwd, env: {} };
  const open = (program: AuthoredHostProcess.IProgram = {}) => {
    const start = AuthoredHostProcess.starter(program);
    const client = new ResidentTransformServeHost(props, start.start);
    return { client, host: start.hosts[0]! };
  };
  for (const name of ["stdout", "stderr"] as const) {
    for (const end of ["end", "destroy"] as const) {
      const { client, host } = open();
      try {
        const pending = client.run([], {});
        host[name].write("partial");
        if (end === "end") host[name].end();
        else host[name].destroy();
        await setImmediate();
        assert.equal(
          client.busy,
          false,
          "incomplete pipe left a pending generation",
        );
        assert.equal(await pending, undefined);
        assert.equal(client.alive, false);
        assert.equal(host.held, false);
        assert.ok(host.stdin.destroyed && host.stdout.destroyed);
        assert.ok(host.stderr.destroyed);
        assert.equal(await client.run([], {}), undefined);
        client.dispose();
        assert.deepEqual(host.signals, ["SIGTERM"]);
      } finally {
        client.dispose();
      }
    }
    const idle = open();
    idle.host[name].end();
    await setImmediate();
    assert.equal(idle.client.alive, false);
    assert.equal(await idle.client.run([], {}), undefined);
  }

  const failed = open({ deaf: true, ignores: ["SIGTERM"] });
  const environment = {
    get TEMP(): string {
      throw new Error("request unavailable");
    },
  };
  assert.equal(await failed.client.run([], environment), undefined);
  assert.equal(failed.client.busy, false);
  assert.equal(failed.host.held, false);
  await expireTimer(1_000);
  assert.deepEqual(failed.host.signals, ["SIGTERM", "SIGKILL"]);
  assert.equal(failed.host.running, false);

  class RefusingHost extends AuthoredHostProcess {
    public override readonly stdin = new Writable({
      write() {
        throw new Error("write failed");
      },
    });
  }
  const refusing = new RefusingHost({}, { binary, args: [], options: {} });
  const writer = new ResidentTransformServeHost(
    props,
    () => refusing as unknown as ChildProcess,
  );
  assert.equal(await writer.run([], {}), undefined);
  assert.equal(writer.busy, false);
  assert.equal(refusing.running, false);

  const stalled = open({
    line: (line, host) => {
      const frames = authorTransformServe.frames(JSON.parse(line).nonce, {
        reply: { status: 0 },
      });
      host.stdout.end(frames.stdout);
    },
  });
  const missing = stalled.client.run([], {});
  await expireTimer(1_000);
  assert.equal(await missing, undefined);
  assert.equal(stalled.host.held, false);

  for (const [first, last] of [
    ["stdout", "stderr"],
    ["stderr", "stdout"],
  ] as const) {
    const program = authorTransformServe(({ nonce }, host) => {
      const frames = authorTransformServe.frames(nonce, {
        reply: { status: 0, stdout: "answer" },
      });
      host[first].once("end", () => host[last].write(frames[last]));
      host[first].end(frames[first]);
      return undefined;
    });
    const run = () =>
      ResidentTransformServeHosts.run({ ...props, args: [] }, program.start);
    try {
      for (const count of [1, 2]) {
        assert.deepEqual(await run(), {
          status: 0,
          stdout: "answer",
          stderr: "",
        });
        assert.equal(program.hosts.length, count);
        assert.equal(program.hosts.at(-1)!.running, false);
      }
    } finally {
      ResidentTransformServeHosts.dispose();
    }
  }
}
