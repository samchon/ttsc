import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";

/**
 * Verifies a leased transform host survives idle retirement.
 *
 * The idle timer drops an unleased host. A dev server holds a lease so the
 * next edit still finds the same process. Ending the lease lets retirement
 * drop it.
 *
 * 1. Answer once, lease the host, and retire idle hosts.
 * 2. Answer again and require the same process id.
 * 3. End the lease, retire idle hosts, and require a new process id.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls ResidentTransformServeHosts.run, lease, endLease and retireIdle against a Node peer. Process ids come from the peer.
 * @evidence contracts/testing.md#independent-expectations The peer reports its own pid. The same pid is reuse. A different pid is a new process.
 * @evidence contracts/testing.md#distinguishing-cases The leased retirement keeps the process. The unleased retirement replaces it.
 * @evidence contracts/testing.md#execution-ownership The case starts Node peers and no Go build. dispose stops them.
 */
export async function test_resident_transform_serve_hosts_keep_a_leased_host(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-lease-"));
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, HOST);
  const call = (): ResidentTransformServeHosts.ICall => ({
    args: ["echo"],
    binary,
    cwd: os.tmpdir(),
    env: { ...process.env },
  });
  try {
    const first = parse(await ResidentTransformServeHosts.run(call()));
    ResidentTransformServeHosts.lease(call());
    ResidentTransformServeHosts.retireIdle();
    const leased = parse(await ResidentTransformServeHosts.run(call()));
    assert.equal(leased.pid, first.pid);
    ResidentTransformServeHosts.endLease(call());
    ResidentTransformServeHosts.retireIdle();
    const replaced = parse(await ResidentTransformServeHosts.run(call()));
    assert.notEqual(replaced.pid, first.pid);
  } finally {
    ResidentTransformServeHosts.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function parse(
  answer: ResidentTransformServeHost.IAnswer | undefined,
): { pid: number } {
  assert.ok(answer);
  assert.equal(answer.status, 0);
  return JSON.parse(answer.stdout);
}

const HOST = `
const readline = require("node:readline");
if (process.argv[2] !== "transform-serve") process.exit(2);
readline.createInterface({ input: process.stdin }).on("line", (line) => {
  const request = JSON.parse(line);
  process.stderr.write("ttsc-transform-serve:" + request.nonce + "\\n");
  process.stdout.write(JSON.stringify({
    ttscTransformServe: request.nonce,
    status: 0,
    stdout: JSON.stringify({ pid: process.pid }) + "\\n",
  }) + "\\n");
});
`;
