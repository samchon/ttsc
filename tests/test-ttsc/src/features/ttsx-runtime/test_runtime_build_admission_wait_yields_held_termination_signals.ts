import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { HeldTerminationSignals } from "../../../../../packages/ttsc/src/launcher/internal/runtime/HeldTerminationSignals";

/**
 * Verifies a launcher waiting for another run's build ends at once on a
 * termination signal.
 *
 * Ttsx holds SIGINT and SIGTERM so it can clean up before it ends, but a
 * listener runs only when the event loop turns. The admission wait blocks the
 * loop for up to ten minutes, so a launcher waiting behind another run's build
 * ignored Ctrl-C for that long.
 *
 * 1. In process: a blocking wait runs without the held listeners, keeps a listener
 *    other code installed, and restores the held ones afterwards; a hold
 *    released meanwhile stays released.
 * 2. Across processes, where the platform can deliver a catchable signal: a
 *    process holding both signals and blocked waiting for a producer this test
 *    holds ends by SIGINT, and by SIGTERM, within seconds.
 *
 * @evidence contracts/testing.md#behavioral-verification The production admission wait runs in a real child process behind a lock the test really holds, and the test sends it real signals.
 * @evidence contracts/testing.md#independent-expectations Ending by the very signal sent, before a deadline far below the ten-minute wait, follows from the operating system's default action, not from the code under test.
 * @evidence contracts/testing.md#distinguishing-cases Held, foreign and released listeners separate the removal rule; SIGINT and SIGTERM are the two signals a terminal and a supervisor send. Windows cannot send a catchable signal to another process, and process.kill there ends it outright, so the cross-process step runs on POSIX while the listener step runs everywhere.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary lock root and children; it kills a child that outlives the deadline, releases its lock and removes the root in finally.
 */
export async function test_runtime_build_admission_wait_yields_held_termination_signals(): Promise<void> {
  // 1. The listeners a blocking wait sets aside.
  const held = (): void => undefined;
  const foreign = (): void => undefined;
  const late = (): void => undefined;
  const release = HeldTerminationSignals.hold("SIGINT", held);
  const releaseLate = HeldTerminationSignals.hold("SIGINT", late);
  process.on("SIGINT", foreign);
  try {
    const inside = HeldTerminationSignals.whileBlocked(() => {
      releaseLate();
      return process.listeners("SIGINT");
    });
    assert.equal(inside.includes(held), false);
    assert.equal(inside.includes(late), false);
    assert.equal(inside.includes(foreign), true);
    assert.equal(process.listeners("SIGINT").includes(held), true);
    assert.equal(process.listeners("SIGINT").includes(late), false);
  } finally {
    release();
    process.removeListener("SIGINT", foreign);
  }
  assert.equal(process.listeners("SIGINT").includes(held), false);

  // 2. A blocked waiter ends on either signal.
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
      "../../../fixtures/runtime-build-admission/waiter.cjs",
      import.meta.url,
    ),
  );
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-admission-signal-"));
  const lockDir = path.join(root, "request.lock");
  const producer = RuntimeBuildAdmission.enter(lockDir);
  assert.ok(typeof producer === "object", "the test holds the request");
  try {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const child = childProcess.spawn(
        process.execPath,
        ["--import", loader, waiter],
        {
          env: {
            ...process.env,
            ADMISSION_MODULE: module(
              "compiler/internal/build/RuntimeBuildAdmission.ts",
            ),
            SIGNALS_MODULE: module(
              "launcher/internal/runtime/HeldTerminationSignals.ts",
            ),
            LOCK_DIR: lockDir,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let stderr = "";
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      const closed = new Promise<NodeJS.Signals | null>((resolve) =>
        child.once("close", (_code, ended) => resolve(ended)),
      );
      try {
        // The child records itself as a waiter once it blocks.
        const waiters = path.join(lockDir, "current", "waiters");
        const deadline = Date.now() + 60_000;
        while (
          !fs.existsSync(waiters) ||
          fs.readdirSync(waiters).length === 0
        ) {
          assert.ok(
            Date.now() <= deadline,
            `the waiter never waited: ${stderr}`,
          );
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        const sentAt = Date.now();
        child.kill(signal);
        const ended = await Promise.race([
          closed,
          new Promise<"blocked">((resolve) =>
            setTimeout(() => resolve("blocked"), 10_000),
          ),
        ]);
        assert.equal(ended, signal, `${signal}: ${stderr}`);
        assert.ok(Date.now() - sentAt < 10_000);
        fs.rmSync(waiters, { recursive: true, force: true });
      } finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await closed;
      }
    }
  } finally {
    producer.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
}
