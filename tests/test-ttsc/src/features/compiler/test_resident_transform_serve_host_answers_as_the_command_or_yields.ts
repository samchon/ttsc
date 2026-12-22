import assert from "node:assert/strict";
import path from "node:path";

import { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";
import { authorTransformServe } from "../../internal/authorTransformServe";

/**
 * Verifies a resident transform host answers exactly what the one-shot command
 * would have produced, or yields to that command.
 *
 * A wrong answer here becomes the user's output, and an answer that never comes
 * hangs their build. A host can fail in every way a process can.
 *
 * 1. Read what the client starts and writes for a script and an executable.
 * 2. Deliver one answer in every order and split of its two streams.
 * 3. End, break or corrupt the host at each point of a generation, and require the
 *    client to yield, stop the host and stay usable as a dead one.
 * 4. Deliver a large answer in small chunks with work linear in its size.
 *
 * @evidence contracts/testing.md#behavioral-verification The production client runs against a host that lives in this process behind the start function the client takes; its start request, request line, answers, signals and hold on the event loop are observed.
 * @evidence contracts/testing.md#independent-expectations The protocol's literal frames define every answer, and each row names the end it authored.
 * @evidence contracts/testing.md#distinguishing-cases Plugin output before and between frames, both frame orders, single-byte chunks, five malformed replies, five ends, a busy host and output outside a generation are separate rows. A client that rejoins the stream per chunk copies gigabytes for the large answer.
 * @evidence contracts/testing.md#execution-ownership The case starts no process, and every host ends with it.
 */
export async function test_resident_transform_serve_host_answers_as_the_command_or_yields(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-transform-serve-");
  const env = { MODE: "test" };
  const open = (
    program: ReturnType<typeof AuthoredHostProcess.starter>,
    binary = path.join(root, "host.cjs"),
  ) => {
    const client = new ResidentTransformServeHost(
      { binary, cwd: root, env },
      program.start,
    );
    return { client, host: program.hosts.at(-1)! };
  };
  const silent = () => authorTransformServe(() => undefined);

  // 1. What the client starts and writes.
  const ledger = new TestFailureLedger();
  for (const name of ["host.cjs", "host.mjs", "host.js", "host.ts", "host"])
    ledger.row(`starts ${name}`, () => {
      const binary = path.join(root, name);
      const { client, host } = open(silent(), binary);
      try {
        const script = name !== "host";
        assert.deepEqual(host.command, {
          args: script ? [binary, "transform-serve"] : ["transform-serve"],
          binary: script ? process.execPath : binary,
          options: {
            cwd: root,
            env,
            stdio: ["pipe", "pipe", "pipe"],
            windowsHide: true,
          },
        });
        assert.equal(host.held, false, "an idle host keeps no process alive");
      } finally {
        client.dispose();
      }
    });
  ledger.throwIfFailed("a host was started wrong");
  const lines: authorTransformServe.IRequest[] = [];
  const recorder = open(
    authorTransformServe((request) => {
      lines.push(request);
      return { reply: { status: 0 } };
    }),
  );
  const reuse: Required<ResidentTransformServeHost.IReuse> = {
    changed: ["src/a.ts"],
    complete: false,
    external: [],
    generation: "g1",
    invalidate: false,
    programGeneration: "g0",
    publishSnapshot: false,
    wholeGraph: true,
  };
  await recorder.client.run(["--x"], { TEMP: "t", TMP: null });
  await recorder.client.run([], {}, reuse);
  assert.deepEqual(
    lines.map(({ nonce: _, ...request }) => request),
    [
      { args: ["--x"], environment: { TEMP: "t", TMP: null } },
      { args: [], environment: {}, ...reuse },
    ],
  );
  assert.notEqual(lines[0]!.nonce, lines[1]!.nonce);
  recorder.client.dispose();

  // 2. One answer, however its bytes arrive.
  const written = {
    before: { stderr: "plugin-err é\n", stdout: 'plugin-out é\n{"x":1}\n' },
    reply: { generation: "g2", status: 3, stdout: "envelope é\n" },
  };
  const expected = {
    generation: "g2",
    status: 3,
    stderr: "plugin-err é\n",
    stdout: 'plugin-out é\n{"x":1}\nenvelope é\n',
  };
  for (const order of [
    ["stderr", "stdout"],
    ["stdout", "stderr"],
  ] as const)
    for (const size of [1, 7, 1 << 20])
      await ledger.rowAsync(`${order} in ${size}`, async () => {
        const { client, host } = open(
          AuthoredHostProcess.starter({
            line: (line, self) => {
              const frames = authorTransformServe.frames(
                JSON.parse(line).nonce,
                written,
              );
              for (const stream of order) {
                const bytes = Buffer.from(frames[stream]);
                for (let at = 0; at < bytes.length; at += size)
                  self[stream].write(bytes.subarray(at, at + size));
              }
            },
          }),
        );
        try {
          const running = client.run([], {});
          assert.equal(client.busy, true);
          assert.equal(host.held, true, "an answer keeps the caller alive");
          assert.equal(
            await client.run([], {}),
            undefined,
            "a busy host yields without disturbing its generation",
          );
          assert.deepEqual(await running, expected);
          assert.equal(client.busy, false);
          assert.equal(client.alive, true);
          assert.equal(host.held, false);
        } finally {
          client.dispose();
        }
      });
  ledger.throwIfFailed("an answer depended on how its bytes arrived");
  const idle = open(authorTransformServe(() => ({ reply: { status: 0 } })));
  idle.host.stdout.write("printed between generations\n");
  await turn();
  assert.deepEqual(await idle.client.run([], {}), {
    status: 0,
    stderr: "",
    stdout: "",
  });
  idle.client.dispose();

  // 3. Every end of a host yields, stops the host and leaves the client dead.
  const answer = (reply: Record<string, unknown>) =>
    authorTransformServe(() => ({ reply }));
  const ending = (end: (host: AuthoredHostProcess) => void) =>
    authorTransformServe((_, host) => void end(host));
  const ends: Record<string, ReturnType<typeof AuthoredHostProcess.starter>> = {
    "a reply without a status": answer({ stdout: "" }),
    "a status that is no number": answer({ status: "0" }),
    "standard output that is no text": answer({ status: 0, stdout: 1 }),
    "a generation that is no text": answer({ status: 0, generation: 1 }),
    "a reply that is no JSON": AuthoredHostProcess.starter({
      line: (line, host) => {
        const { nonce } = JSON.parse(line);
        host.stderr.write(`ttsc-transform-serve:${nonce}\n`);
        host.stdout.write(`{"ttscTransformServe":"${nonce}", broken\n`);
      },
    }),
    "an ordinary exit": ending((host) => host.exit(0)),
    "a crash": ending((host) => host.exit(9)),
    "a signal": ending((host) => host.exit("SIGKILL")),
    "a failed start": ending((host) => host.emit("error", new Error("ENOENT"))),
    "a broken input": ending((host) => host.stdin.destroy(new Error("EPIPE"))),
    "a broken output": ending((host) =>
      host.stdout.destroy(new Error("ECONNRESET")),
    ),
    "a broken error output": ending((host) =>
      host.stderr.destroy(new Error("ECONNRESET")),
    ),
  };
  for (const [name, program] of Object.entries(ends))
    await ledger.rowAsync(name, async () => {
      const { client, host } = open(program);
      try {
        assert.equal(await client.run([], {}), undefined);
        assert.equal(client.alive, false);
        assert.equal(client.busy, false);
        assert.equal(host.stdin.destroyed, true);
        assert.equal(host.running, false);
        assert.equal(await client.run([], {}), undefined, "a later request");
      } finally {
        client.dispose();
      }
    });
  ledger.throwIfFailed("a host that ended was still believed");
  const { client, host } = open(silent());
  const pending = client.run([], {});
  client.dispose();
  client.dispose();
  assert.equal(await pending, undefined);
  assert.deepEqual(host.signals, ["SIGTERM"]);
  assert.equal(host.held, false);

  // 4. The work of a large answer grows with its size, not with its square.
  let nonce = "";
  const large = open(
    authorTransformServe((request) => {
      nonce = request.nonce;
      return undefined;
    }),
  );
  const answering = large.client.run([], {});
  while (nonce === "") await turn();
  const text = "x".repeat(8 << 20);
  const frames = authorTransformServe.frames(nonce, {
    reply: { status: 0, stdout: text },
  });
  const stream = Buffer.from(frames.stdout);
  const chunks: Buffer[] = [];
  for (let at = 0; at < stream.length; at += 2 << 10)
    chunks.push(stream.subarray(at, at + (2 << 10)));
  // A plain reader joins the chunks once and parses the line once.
  let started = process.cpuUsage();
  JSON.parse(Buffer.concat(chunks).toString("utf8"));
  const plain = spent(started);
  started = process.cpuUsage();
  large.host.stderr.emit("data", Buffer.from(frames.stderr));
  for (const chunk of chunks) large.host.stdout.emit("data", chunk);
  const work = spent(started);
  assert.equal((await answering)?.stdout === text, true);
  assert.ok(
    work <= 10 * Math.max(plain, 50),
    `the client spent ${work} ms where a plain reader spent ${plain} ms`,
  );
  large.client.dispose();
}

function turn(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve));
}

/** Processor milliseconds this process spent since `started`. */
function spent(started: NodeJS.CpuUsage): number {
  const { system, user } = process.cpuUsage(started);
  return (system + user) / 1_000;
}
