import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ResidentTransformServeHosts } from "../../../../../packages/ttsc/src/compiler/internal/ResidentTransformServeHosts";

/**
 * Verifies that overlapping transforms keep each project's warm host.
 *
 * 1. Warm two projects that use the same executable and environment.
 * 2. Hold a second generation for the first project and run the other.
 * 3. Require the other project to answer from its original process during the
 *    overlap and the first project to answer from its own process later.
 *
 * @evidence contracts/testing.md#behavioral-verification The source registry starts peers that report their pids. The first project's gate forces an overlap at its host.
 * @evidence contracts/testing.md#independent-expectations A pid identifies where a project ran, and the gate holds the first process until the second answer arrives.
 * @evidence contracts/testing.md#distinguishing-cases The first request warms each project and an overlapping request must retain that project's host.
 * @evidence contracts/testing.md#execution-ownership The unit invokes the registry with protocol peers and joins them before deleting their shared fixture.
 */
export async function test_resident_transform_serve_hosts_keep_warm_projects_during_overlaps(): Promise<void | false> {
  // One processor allows one host. The runner reports such a skip.
  if (ResidentTransformServeHosts.MAX_HOSTS < 2) return false;
  const root = fs.mkdtempSync(
    path.join(os.tmpdir(), "ttsc-transform-affinity-"),
  );
  const binary = path.join(root, "host.cjs");
  const alpha = path.join(root, "alpha");
  const beta = path.join(root, "beta");
  const entered = path.join(root, "entered");
  const release = path.join(root, "release");
  const env = { ...process.env, TTSC_TRANSFORM_AFFINITY: root };
  const run = (cwd: string, args: string[] = ["echo"]) => {
    // Include the v0.39.6 request's capability to exercise the same input
    // against the dispatcher that dropped project affinity.
    const request = { binary, args, cwd, env, projects: true };
    return ResidentTransformServeHosts.run(request);
  };
  try {
    fs.writeFileSync(binary, HOST);
    fs.mkdirSync(alpha);
    fs.mkdirSync(beta);
    const firstAlpha = await run(alpha);
    const firstBeta = await run(beta);
    assert.ok(firstAlpha && firstBeta);
    const held = run(alpha, ["wait"]);
    try {
      await until(() => fs.existsSync(entered));
      const overlapping = await run(beta);
      assert.equal(overlapping?.stdout, firstBeta.stdout);
    } finally {
      fs.writeFileSync(release, "");
      assert.equal((await held)?.stdout, firstAlpha.stdout);
    }
    assert.notEqual(firstAlpha.stdout, firstBeta.stdout);
    assert.equal((await run(beta))?.stdout, firstBeta.stdout);
  } finally {
    ResidentTransformServeHosts.dispose();
    const pids = fs
      .readdirSync(root)
      .filter((name) => name.endsWith(".pid"))
      .map((name) => Number.parseInt(name, 10));
    await until(() => pids.every((pid) => !running(pid)));
    fs.rmSync(root, { force: true, maxRetries: 10, recursive: true });
  }
}

function running(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Wait for `condition`; the limit only ends a hang. */
async function until(condition: () => boolean): Promise<void> {
  const limit = performance.now() + 120_000;
  while (performance.now() < limit) {
    if (condition()) return;
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  assert.fail("condition not reached");
}

const HOST = `
const fs = require("node:fs");
const path = require("node:path");
const readline = require("node:readline");
if (process.argv[2] !== "transform-serve") process.exit(2);
const root = process.env.TTSC_TRANSFORM_AFFINITY;
fs.writeFileSync(path.join(root, process.pid + ".pid"), "");
readline.createInterface({ input: process.stdin }).on("line", async (line) => {
  const { nonce, args } = JSON.parse(line);
  if (args?.[0] === "wait") {
    fs.writeFileSync(path.join(root, "entered"), "");
    while (!fs.existsSync(path.join(root, "release")))
      await new Promise((resolve) => setTimeout(resolve, 10));
  }
  process.stderr.write("ttsc-transform-serve:" + nonce + "\\n");
  process.stdout.write(JSON.stringify({ ttscTransformServe: nonce, status: 0, stdout: String(process.pid) }) + "\\n");
});
`;
