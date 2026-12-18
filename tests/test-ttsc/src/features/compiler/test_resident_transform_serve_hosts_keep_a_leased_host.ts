import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import type { ResidentTransformServeHost } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHost";
import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";

/**
 * Verifies a leased transform host survives idle retirement until its last
 * owner releases it.
 *
 * The idle timer drops an unleased host. A dev server holds a lease so the next
 * edit still finds the same process, and two overlapping dev servers can hold
 * the same host (samchon/ttsc#2168). One owner's release must not end the
 * other's lease, and an owner whose invocation changed, such as after a rebuilt
 * plugin, must not keep the host it no longer reaches.
 *
 * 1. Answer once, have two owners lease the host, and retire idle hosts.
 * 2. Release the first owner, retire idle hosts, answer again and require the same
 *    process id.
 * 3. Have the second owner lease an invocation with another environment, retire
 *    idle hosts, and require a new process id for the first invocation while
 *    the moved one keeps its process.
 * 4. Release the second owner, retire idle hosts, and require a new process id for
 *    the moved invocation.
 * 5. Lease the first invocation again, then an invocation no host can answer,
 *    retire idle hosts, and require a new process id for the first invocation.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls ResidentTransformServeHosts.run, lease, release and retireIdle against a Node peer. Process ids come from the peer.
 * @evidence contracts/testing.md#independent-expectations The peer reports its own pid. The same pid is reuse. A different pid is a new process.
 * @evidence contracts/testing.md#distinguishing-cases A retirement while one owner holds the host keeps the process. The retirement after the last owner moves or releases replaces it.
 * @evidence contracts/testing.md#execution-ownership The case starts Node peers and no Go build. dispose stops them.
 */
export async function test_resident_transform_serve_hosts_keep_a_leased_host(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-lease-"));
  const binary = path.join(root, "host.cjs");
  fs.writeFileSync(binary, HOST);
  const call = (moved = false): ResidentTransformServeHosts.ICall => ({
    args: ["echo"],
    binary,
    cwd: os.tmpdir(),
    env: { ...process.env, ...(moved ? { TTSC_LEASE_MOVED: "1" } : {}) },
  });
  try {
    const first = parse(await ResidentTransformServeHosts.run(call()));
    const owners = [{}, {}] as const;
    for (const owner of owners)
      ResidentTransformServeHosts.lease(call(), owner);
    ResidentTransformServeHosts.retireIdle();
    ResidentTransformServeHosts.release(owners[0]);
    ResidentTransformServeHosts.retireIdle();
    const leased = parse(await ResidentTransformServeHosts.run(call()));
    assert.equal(leased.pid, first.pid);
    const moved = parse(await ResidentTransformServeHosts.run(call(true)));
    assert.notEqual(moved.pid, first.pid);
    ResidentTransformServeHosts.lease(call(true), owners[1]);
    ResidentTransformServeHosts.retireIdle();
    const replaced = parse(await ResidentTransformServeHosts.run(call()));
    assert.notEqual(replaced.pid, first.pid);
    assert.equal(
      parse(await ResidentTransformServeHosts.run(call(true))).pid,
      moved.pid,
    );
    ResidentTransformServeHosts.release(owners[1]);
    ResidentTransformServeHosts.retireIdle();
    assert.notEqual(
      parse(await ResidentTransformServeHosts.run(call(true))).pid,
      moved.pid,
    );

    const current = parse(await ResidentTransformServeHosts.run(call())).pid;
    ResidentTransformServeHosts.lease(call(), owners[0]);
    ResidentTransformServeHosts.lease(
      { ...call(), binary: path.join(root, "missing.cjs") },
      owners[0],
    );
    ResidentTransformServeHosts.retireIdle();
    assert.notEqual(
      parse(await ResidentTransformServeHosts.run(call())).pid,
      current,
      "an owner whose invocation reaches no host holds none",
    );
  } finally {
    ResidentTransformServeHosts.dispose();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function parse(answer: ResidentTransformServeHost.IAnswer | undefined): {
  pid: number;
} {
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
