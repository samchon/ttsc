import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeBuildAdmission } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildAdmission";
import { OwnedSynchronousProcess } from "../../../../../packages/ttsc/src/internal/OwnedSynchronousProcess";
import { createLockPause } from "../../../../../packages/ttsc/src/internal/createLockPause";
import { DependencyBuildAdmission } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildAdmission";
import { acquireDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/acquireDependencyBuildLock";
import { releaseDependencyBuildLock } from "../../../../../packages/ttsc/src/launcher/internal/runtime/releaseDependencyBuildLock";
import { HeldTerminationSignals } from "../../../../../packages/ttsc/src/system/process/HeldTerminationSignals";

/**
 * Verifies every shared synchronous wait for another process sets the held
 * termination listeners aside until the event loop turns.
 *
 * A listener runs only when the event loop turns. Only the runtime build
 * admission set the listeners aside; the plugin build lock, the source-plugin
 * task sleeps and the dependency build admission still blocked with them
 * installed, so a process holding them, as ttsx and `ttsc --watch` do, kept a
 * signal until the wait ended, up to ten minutes. The runtime directory lock
 * blocks through the same wait.
 *
 * 1. Hold the dependency lock the admission waits for, and leave the lock of a
 *    runtime build with a producer that ended.
 * 2. For each wait, hold a listener and run the wait: the listener is aside after
 *    it and back once the event loop turns.
 *
 * @evidence contracts/testing.md#behavioral-verification The production waits run unchanged: the protocol sleeps and a dependency admission behind a lock the test really holds.
 * @evidence contracts/testing.md#independent-expectations process.listeners is Node's own record of what a signal would reach.
 * @evidence contracts/testing.md#distinguishing-cases Each shared wait is checked separately, before and after the event loop turns.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary lock root, releases its lock and removes the root in finally.
 */
export async function test_synchronous_waits_yield_held_termination_signals(): Promise<void> {
  // 1. The lock the dependency admission waits for.
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-held-signals-"));
  try {
    const lockDir = path.join(root, "dependency.lock");
    const lease = acquireDependencyBuildLock(lockDir);
    assert.ok(lease !== null, "the test holds the dependency lock");
    try {
      // A producer that ended, so the build admission returns after one look.
      const produced = path.join(root, "build.lock");
      assert.ok(acquireDependencyBuildLock(produced) !== null);
      const record = path.join(produced, "current", "owner.json");
      fs.writeFileSync(
        record,
        JSON.stringify({
          ...JSON.parse(fs.readFileSync(record, "utf8")),
          pid: 2_147_483_646,
        }),
      );

      // 2. Each shared wait sets the held listener aside until the loop turns.
      const waits: [string, () => void][] = [
        ["pause of a lock wait", () => createLockPause()(1)],
        ["plain sleep", () => HeldTerminationSignals.sleep(1)],
        [
          "runtime build admission",
          () => assert.equal(RuntimeBuildAdmission.enter(produced), "retry"),
        ],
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
}
