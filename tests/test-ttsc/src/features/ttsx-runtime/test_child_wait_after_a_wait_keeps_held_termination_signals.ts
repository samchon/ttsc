import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { HeldTerminationSignals } from "../../../../../packages/ttsc/src/internal/HeldTerminationSignals";
import { spawnSyncResilient } from "../../../../../packages/ttsc/src/internal/spawnSyncResilient";

/**
 * Verifies a synchronous child wait that follows a wait in the same synchronous
 * stretch keeps the held termination listeners, so a launcher interrupted
 * during a compile after its admission runs its cleanup.
 *
 * 1. In process: after a shared wait sets a held listener aside, a child spawned
 *    before the event loop turns runs with it installed, and it stays installed
 *    once, also after the loop turns.
 * 2. Across processes, on POSIX: a process holding SIGTERM, which waits once and
 *    then waits for a child, ends through its listener's cleanup when SIGTERM
 *    arrives while that child runs. The child announces itself and ends only
 *    after the signal was sent.
 *
 * @evidence contracts/testing.md#behavioral-verification The production wait and the production synchronous spawn run unchanged, in process and in a real child that receives a real signal.
 * @evidence contracts/testing.md#independent-expectations process.listeners is Node's own record, and a process that ends by the signal's default action leaves no cleanup marker and reports the signal, which the operating system decides.
 * @evidence contracts/testing.md#distinguishing-cases The in-process step checks the listener before the loop turns, where the set-aside listener used to stay away, and after it, where a second installation would show; the cross-process step tells cleanup from the default action. Windows cannot send a catchable signal to another process, so that step runs on POSIX.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary root and child; it kills a child that outlives the deadline and removes the root in finally.
 */
export async function test_child_wait_after_a_wait_keeps_held_termination_signals(): Promise<void> {
  // 1. A child wait after a wait runs with the held listener installed.
  const listener = (): void => undefined;
  const release = HeldTerminationSignals.hold("SIGINT", listener);
  try {
    HeldTerminationSignals.wait(
      new Int32Array(new SharedArrayBuffer(4)),
      0,
      0,
      1,
    );
    assert.equal(
      process.listeners("SIGINT").includes(listener),
      false,
      "the wait sets the listener aside",
    );
    const child = spawnSyncResilient(process.execPath, ["-e", ""], {
      stdio: "ignore",
    });
    assert.equal(child.status, 0);
    assert.equal(
      process.listeners("SIGINT").includes(listener),
      true,
      "the child wait runs without the held listener",
    );
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      process.listeners("SIGINT").filter((entry) => entry === listener).length,
      1,
      "the listener is installed once",
    );
  } finally {
    release();
  }
  assert.equal(process.listeners("SIGINT").includes(listener), false);

  // 2. SIGTERM during that child ends the process through its cleanup.
  if (process.platform === "win32") return;
  const loader = new URL(
    "../../../../../config/register-unit-loader.mjs",
    import.meta.url,
  ).href;
  const module = (relative: string): string =>
    fileURLToPath(
      new URL(`../../../../../packages/ttsc/src/${relative}`, import.meta.url),
    );
  const waiter = fileURLToPath(
    new URL(
      "../../../fixtures/held-termination-signals/child-waiter.cjs",
      import.meta.url,
    ),
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-held-signals-"));
  const ready = path.join(root, "ready");
  const cleaned = path.join(root, "cleaned");
  const end = path.join(root, "end");
  const waiting = childProcess.spawn(
    process.execPath,
    ["--import", loader, waiter],
    {
      env: {
        ...process.env,
        CLEANED_FILE: cleaned,
        END_FILE: end,
        READY_FILE: ready,
        SIGNALS_MODULE: module("internal/HeldTerminationSignals.ts"),
        SPAWN_MODULE: module("internal/spawnSyncResilient.ts"),
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let output = "";
  waiting.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
  waiting.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
  const closed = new Promise<[number | null, NodeJS.Signals | null]>(
    (resolve) =>
      waiting.once("close", (code, signal) => resolve([code, signal])),
  );
  try {
    const deadline = Date.now() + 60_000;
    while (!fs.existsSync(ready)) {
      assert.ok(Date.now() <= deadline, `the waiter never started: ${output}`);
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    // The child itself announced that it runs, so the signal meets the wait.
    waiting.kill("SIGTERM");
    fs.writeFileSync(end, "");
    const [code, signal] = await Promise.race([
      closed,
      new Promise<[null, "blocked"]>((resolve) =>
        setTimeout(() => resolve([null, "blocked"]), 30_000),
      ),
    ]);
    assert.deepEqual([code, signal], [0, null], output);
    assert.equal(fs.existsSync(cleaned), true, "the listener cleaned up");
  } finally {
    fs.writeFileSync(end, "");
    if (waiting.exitCode === null && waiting.signalCode === null)
      waiting.kill("SIGKILL");
    await closed;
    fs.rmSync(root, { recursive: true, force: true });
  }
}
