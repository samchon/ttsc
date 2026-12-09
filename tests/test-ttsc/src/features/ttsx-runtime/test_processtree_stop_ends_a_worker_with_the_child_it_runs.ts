import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { ProcessTree } from "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessTree";

/**
 * Verifies stopping a ttsx background worker also ends the child it runs
 * synchronously, as a dependency prebuild worker runs the compiler.
 *
 * Stopping only the worker's own process left that child running on POSIX,
 * writing into the run directory the launcher removes next.
 *
 * 1. Start a worker that runs a long-lived child with `spawnSync` and wait for the
 *    child's pid.
 * 2. Stop the worker while it waits on that child.
 * 3. Require the child to end well before its own lifetime would.
 *
 * @evidence contracts/testing.md#behavioral-verification Real processes run the production spawn and stop; the grandchild's liveness is asked of the operating system.
 * @evidence contracts/testing.md#independent-expectations The grandchild sleeps a minute of its own accord, so only the stop can end it within the deadline.
 * @evidence contracts/testing.md#distinguishing-cases Signalling the worker alone leaves the POSIX grandchild alive past the deadline; on Windows the job object ends it either way, so this pins the behaviour there.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary scripts and processes, and finally kills a surviving grandchild and removes the tree.
 */
export async function test_processtree_stop_ends_a_worker_with_the_child_it_runs(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-process-tree-"));
  let grandchild: number | undefined;
  try {
    const pidFile = path.join(root, "grandchild.pid");
    const worker = path.join(root, "worker.cjs");
    fs.writeFileSync(
      worker,
      [
        `const { spawnSync } = require("node:child_process");`,
        `spawnSync(process.execPath, ["-e", ${JSON.stringify(
          `require("node:fs").writeFileSync(process.argv[1], String(process.pid)); setTimeout(() => {}, 60000);`,
        )}, ${JSON.stringify(pidFile)}], { stdio: "ignore", windowsHide: true });`,
      ].join("\n"),
    );
    const child = ProcessTree.spawn(process.execPath, [worker], {
      stdio: "ignore",
      windowsHide: true,
    });
    child.on("error", () => undefined);
    const deadline = Date.now() + 30_000;
    while (!fs.existsSync(pidFile) || fs.readFileSync(pidFile, "utf8") === "") {
      assert.ok(Date.now() < deadline, "the worker started its child");
      await wait(25);
    }
    grandchild = Number(fs.readFileSync(pidFile, "utf8"));

    await ProcessTree.stop(child);
    assert.ok(
      child.exitCode !== null || child.signalCode !== null,
      "the worker closed",
    );
    const ended = Date.now() + 10_000;
    while (alive(grandchild)) {
      assert.ok(Date.now() < ended, "the worker's child ended with it");
      await wait(50);
    }
    grandchild = undefined;
  } finally {
    if (grandchild !== undefined && alive(grandchild))
      try {
        process.kill(grandchild);
      } catch {
        // It ended meanwhile.
      }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

function wait(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
