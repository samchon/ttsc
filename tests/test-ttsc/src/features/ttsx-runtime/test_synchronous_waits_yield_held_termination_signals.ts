import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { HeldTerminationSignals } from "../../../../../packages/ttsc/src/internal/HeldTerminationSignals";
import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { resolvePhysicalPath } from "../../../../../packages/ttsc/src/internal/pathIdentity/resolvePhysicalPath";
import { DependencyBuildAdmission } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildAdmission";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { PluginBuildLockProtocol } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockProtocol";

/**
 * Verifies every synchronous wait for another process sets the held termination
 * listeners aside, so a process holding them for cleanup, as ttsx and `ttsc
 * --watch` do, ends at once on a signal instead of after the wait.
 *
 * A listener runs only when the event loop turns. Only the runtime build
 * admission set the listeners aside; the plugin build lock, the source-plugin
 * task sleeps, the dependency build admission and the runtime directory lock
 * still blocked with them installed, so a signal waited for the lock, up to ten
 * minutes.
 *
 * 1. In process: after each shared wait, a held listener is set aside until the
 *    event loop turns, and back afterwards.
 * 2. Across processes, where the platform can deliver a catchable signal: a
 *    process holding both signals and blocked behind a runtime directory lock
 *    this test holds ends by SIGINT, and by SIGTERM, within seconds.
 *
 * @evidence contracts/testing.md#behavioral-verification The production waits run unchanged: the protocol sleeps and a dependency admission behind a lock the test really holds in process, and the runtime directory lock in a real child process that receives real signals.
 * @evidence contracts/testing.md#independent-expectations Ending by the very signal sent, before a deadline far below the ten-minute lock budget, follows from the operating system's default action, not from the code under test; process.listeners is Node's own record.
 * @evidence contracts/testing.md#distinguishing-cases Each shared wait is checked separately before and after the event loop turns, and SIGINT and SIGTERM are the two signals a terminal and a supervisor send. Windows cannot send a catchable signal to another process, and process.kill there ends it outright, so the cross-process step runs on POSIX while the in-process step runs everywhere.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary lock roots and children; it kills a child that outlives the deadline, releases its locks and removes the roots in finally.
 */
export async function test_synchronous_waits_yield_held_termination_signals(): Promise<void> {
  // 1. Each shared wait sets the held listener aside until the loop turns.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-held-signals-"));
  try {
    const lockDir = path.join(root, "dependency.lock");
    const lease = acquireDependencyBuildLock(lockDir);
    assert.ok(lease !== null, "the test holds the dependency lock");
    try {
      const waits: [string, () => void][] = [
        ["plugin build lock sleep", () => PluginBuildLockProtocol.sleepSync(1)],
        ["source-plugin task sleep", () => OwnedSynchronousProcess.sleep(1)],
        [
          "dependency build admission",
          () =>
            assert.throws(() =>
              DependencyBuildAdmission.wait(
                path.join(root, "cache"),
                path.join(root, "cache", "meta.json"),
                lockDir,
                120,
              ),
            ),
        ],
      ];
      for (const [name, wait] of waits) {
        const listener = (): void => undefined;
        const release = HeldTerminationSignals.hold("SIGINT", listener);
        try {
          assert.equal(
            process.listeners("SIGINT").includes(listener),
            true,
            name,
          );
          wait();
          assert.equal(
            process.listeners("SIGINT").includes(listener),
            false,
            `${name} keeps the listener while it blocks`,
          );
          await new Promise((resolve) => setImmediate(resolve));
          assert.equal(
            process.listeners("SIGINT").includes(listener),
            true,
            `${name} never gives the listener back`,
          );
        } finally {
          release();
        }
      }
    } finally {
      releaseDependencyBuildLock(lockDir, lease);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }

  // 2. A process blocked behind the runtime directory lock ends on either
  //    signal.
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
      "../../../fixtures/held-termination-signals/directory-waiter.cjs",
      import.meta.url,
    ),
  );
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-held-signals-"));
  const runtimeRoot = path.join(parent, "runtime");
  fs.mkdirSync(runtimeRoot);
  const lockDir = `${resolvePhysicalPath(runtimeRoot)}.lock`;
  const lease = acquireDependencyBuildLock(lockDir);
  assert.ok(lease !== null, "the test holds the runtime directory lock");
  try {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      const ready = path.join(parent, `${signal}.ready`);
      const child = childProcess.spawn(
        process.execPath,
        ["--import", loader, waiter],
        {
          env: {
            ...process.env,
            SIGNALS_MODULE: module("internal/HeldTerminationSignals.ts"),
            LOCK_MODULE: module(
              "launcher/internal/runtime/withRuntimeDirectoryLock.ts",
            ),
            READY_FILE: ready,
            RUNTIME_ROOT: runtimeRoot,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => (output += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (output += chunk.toString()));
      const closed = new Promise<NodeJS.Signals | null>((resolve) =>
        child.once("close", (_code, ended) => resolve(ended)),
      );
      try {
        const deadline = Date.now() + 60_000;
        while (!fs.existsSync(ready)) {
          assert.ok(
            Date.now() <= deadline,
            `the waiter never started: ${output}`,
          );
          await new Promise((resolve) => setTimeout(resolve, 25));
        }
        // The announcement precedes one failed acquisition and the first
        // sleep, which take milliseconds; from that sleep on the listeners
        // stay aside, since the blocked child never turns its event loop.
        await new Promise((resolve) => setTimeout(resolve, 1_000));
        const sentAt = Date.now();
        child.kill(signal);
        const ended = await Promise.race([
          closed,
          new Promise<"blocked">((resolve) =>
            setTimeout(() => resolve("blocked"), 10_000),
          ),
        ]);
        assert.equal(ended, signal, `${signal}: ${output}`);
        assert.ok(Date.now() - sentAt < 10_000);
      } finally {
        if (child.exitCode === null && child.signalCode === null)
          child.kill("SIGKILL");
        await closed;
      }
    }
  } finally {
    releaseDependencyBuildLock(lockDir, lease);
    fs.rmSync(parent, { recursive: true, force: true });
  }
}
