import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verifies a ttsx background worker, with the compiler it runs, ends when the
 * launcher that owns it ends without stopping it.
 *
 * A POSIX worker leads a process group of its own, so a terminal interrupt does
 * not reach it, and only the launcher's cleanup stopped it. A launcher ended at
 * once, by a signal while it blocked in a synchronous wait or by SIGKILL, left
 * its dependency prebuild workers and their compilers running, writing into the
 * run it abandoned and keeping it claimed.
 *
 * 1. Start an owner that spawns a worker through ProcessTree; the worker follows
 *    its owner and runs a long-lived child synchronously.
 * 2. Kill the owner outright once the child runs, so no cleanup of its own runs.
 * 3. Require the worker and its child to end well before the child's own lifetime
 *    would.
 *
 * @evidence contracts/testing.md#behavioral-verification Real processes run the production spawn and follow; liveness is asked of the operating system.
 * @evidence contracts/testing.md#independent-expectations The child sleeps a minute of its own accord and the owner is killed without running any code, so only following the owner can end them within the deadline.
 * @evidence contracts/testing.md#distinguishing-cases On POSIX a worker that does not follow its owner keeps running in its own group; on Windows the owner's job object ends the tree, which this pins as the platform's mechanism.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary directory and processes, and finally kills any survivor and removes the directory.
 */
export async function test_processtree_child_ends_with_its_owner(): Promise<void> {
  const loader = new URL(
    "../../../../../config/register-unit-loader.mjs",
    import.meta.url,
  ).href;
  const fixture = (name: string): string =>
    fileURLToPath(
      new URL(`../../../fixtures/process-tree/${name}`, import.meta.url),
    );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-process-owner-"));
  const workerPidFile = path.join(root, "worker.pid");
  const grandchildPidFile = path.join(root, "grandchild.pid");
  const survivors: number[] = [];
  const owner = childProcess.spawn(
    process.execPath,
    ["--import", loader, fixture("owner.cjs")],
    {
      env: {
        ...process.env,
        PROCESS_TREE_MODULE: fileURLToPath(
          new URL(
            "../../../../../packages/ttsc/src/launcher/internal/runtime/ProcessTree.ts",
            import.meta.url,
          ),
        ),
        WORKER_SCRIPT: fixture("worker.cjs"),
        WORKER_PID_FILE: workerPidFile,
        GRANDCHILD_PID_FILE: grandchildPidFile,
      },
      stdio: ["ignore", "ignore", "pipe"],
      windowsHide: true,
    },
  );
  let stderr = "";
  owner.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  const closed = new Promise<void>((resolve) =>
    owner.once("close", () => resolve()),
  );
  try {
    const started = Date.now() + 60_000;
    while (!readPid(workerPidFile) || !readPid(grandchildPidFile)) {
      assert.ok(
        Date.now() < started,
        `the worker started its child: ${stderr}`,
      );
      await wait(25);
    }
    survivors.push(readPid(workerPidFile)!, readPid(grandchildPidFile)!);

    owner.kill("SIGKILL");
    await closed;
    const ended = Date.now() + 10_000;
    while (survivors.some(alive)) {
      assert.ok(
        Date.now() < ended,
        `the worker and its child ended with their owner: ${survivors.filter(alive).join(", ")}`,
      );
      await wait(50);
    }
    survivors.length = 0;
  } finally {
    if (owner.exitCode === null && owner.signalCode === null) {
      owner.kill("SIGKILL");
      await closed;
    }
    for (const pid of survivors)
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // It ended meanwhile.
      }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

function readPid(file: string): number | undefined {
  try {
    const text = fs.readFileSync(file, "utf8");
    return text === "" ? undefined : Number(text);
  } catch {
    return undefined;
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
