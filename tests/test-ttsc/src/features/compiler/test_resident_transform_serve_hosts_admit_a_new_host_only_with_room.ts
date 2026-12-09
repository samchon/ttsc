import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import diagnostics from "node:diagnostics_channel";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";

/**
 * Verifies resident transform hosts start a new host only when the population
 * has room for it.
 *
 * At most MAX_HOSTS hosts live, busy ones included. A key without a host makes
 * room by retiring the least recently used idle host; when every host is busy
 * it must run one-shot without starting a process that would only be killed.
 *
 * 1. Answer one key, then hold MAX_HOSTS - 1 other keys busy.
 * 2. Answer a new key from a new host that takes the idle host's place.
 * 3. Hold that key busy too, then resolve undefined for another new key without
 *    starting a process.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production ResidentTransformServeHosts.run against real Node `transform-serve` peers and counts the host processes it starts through Node's `child_process` diagnostics channel, which publishes every ChildProcess.
 * @evidence contracts/testing.md#independent-expectations Expected answers come from the peer authored here and the expected process count from MAX_HOSTS and the number of distinct keys, not from registry internals.
 * @evidence contracts/testing.md#distinguishing-cases A full population of busy hosts declines a new key without a start, while a population with an idle host admits one; a registry that starts the host before checking room starts one process more.
 * @evidence contracts/testing.md#execution-ownership The case starts MAX_HOSTS + 1 Node peer processes with no Go build or native compiler; dispose stops every host and the scratch directory is removed afterward.
 */
export async function test_resident_transform_serve_hosts_admit_a_new_host_only_with_room(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-transform-serve-"));
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, HOST);
  const started: ChildProcess[] = [];
  const observe = (message: unknown): void => {
    started.push((message as { process: ChildProcess }).process);
  };
  const hosts = (): number =>
    started.filter((child) => child.spawnargs.includes(binary)).length;
  const call = (
    args: string[],
    key: string,
  ): ResidentTransformServeHosts.ICall => ({
    args,
    binary,
    cwd: os.tmpdir(),
    env: { ...process.env, TTSC_TRANSFORM_SERVE_TEST: key },
  });
  diagnostics.subscribe("child_process", observe);
  const held: Promise<ResidentTransformServeHost.IAnswer | undefined>[] = [];
  try {
    const first = await ResidentTransformServeHosts.run(
      call(["echo"], "first"),
    );
    assert.equal(first?.status, 0);
    for (let index = 1; index < ResidentTransformServeHosts.MAX_HOSTS; ++index)
      held.push(
        ResidentTransformServeHosts.run(call(["hold"], `held-${index}`)),
      );
    assert.equal(hosts(), ResidentTransformServeHosts.MAX_HOSTS);

    const admitted = await ResidentTransformServeHosts.run(
      call(["echo"], "admitted"),
    );
    assert.equal(admitted?.status, 0);
    assert.notEqual(admitted!.stdout, first!.stdout);
    assert.equal(hosts(), ResidentTransformServeHosts.MAX_HOSTS + 1);

    held.push(ResidentTransformServeHosts.run(call(["hold"], "admitted")));
    assert.equal(
      await ResidentTransformServeHosts.run(call(["echo"], "declined")),
      undefined,
    );
    assert.equal(hosts(), ResidentTransformServeHosts.MAX_HOSTS + 1);
  } finally {
    diagnostics.unsubscribe("child_process", observe);
    ResidentTransformServeHosts.dispose();
    await Promise.all(held);
    fs.rmSync(root, { force: true, maxRetries: 10, recursive: true });
  }
}

/**
 * A `transform-serve` peer: `echo` answers at once with its process id as the
 * envelope, and `hold` never answers.
 */
const HOST = `
const readline = require("node:readline");
if (process.argv[2] !== "transform-serve") process.exit(2);
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  if (request.args[0] !== "echo") return;
  process.stderr.write("ttsc-transform-serve:" + request.nonce + "\\n");
  process.stdout.write(
    JSON.stringify({ ttscTransformServe: request.nonce, status: 0, stdout: String(process.pid) }) + "\\n",
  );
});
`;
