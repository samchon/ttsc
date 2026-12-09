import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { HeldTerminationSignals } from "../../../../../packages/ttsc/src/internal/HeldTerminationSignals";
import { PluginBuildLockProtocol } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockProtocol";
import { SourcePackageArtifacts } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePackageArtifacts";
import { spawnGoTool } from "../../../../../packages/ttsc/src/plugin/internal/source/spawnGoTool";

/**
 * Verifies a plugin build's child waits after a lock wait keep the held
 * termination listeners, so a launcher interrupted during a Go build that
 * followed a lock sleep runs its cleanup (samchon/ttsc#2077).
 *
 * A lock wait sets the held listeners aside until the event loop turns. The Go
 * tool on Windows, natively and through a `.cmd` wrapper, and the source
 * package helper started their children without giving them back, so an
 * interrupt during the build ended the launcher by the default action.
 *
 * 1. Hold a SIGINT listener, then sleep through the plugin build lock's wait and
 *    observe the listener set aside.
 * 2. Run the Go tool, its Windows wrapper and the package helper's seal, each
 *    right after such a wait, and require the listener installed once each
 *    child wait returns.
 * 3. Require it installed once after the event loop turns, and gone on release.
 *
 * @evidence contracts/testing.md#behavioral-verification The production lock sleep, spawnGoTool and SourcePackageArtifacts.seal run unchanged; Node itself runs as the tool and the helper.
 * @evidence contracts/testing.md#independent-expectations process.listeners is Node's own record of installed listeners; the expected states follow from the hold and #2077's contract, not from the namespace's internals.
 * @evidence contracts/testing.md#distinguishing-cases Each child follows its own wait, so one restoring child cannot hide another; the check after the loop turns catches a second installation. On POSIX the Go tool runs through spawnSyncResilient, which test_child_wait_after_a_wait_keeps_held_termination_signals owns, and the wrapper case does not exist. A typed descriptor's ttsx evaluation always follows the CommonJS attempt's child, which gives the listeners back first, so its own wait cannot be told apart through the loader's entry.
 * @evidence contracts/testing.md#execution-ownership Node runs as the child of every step, so no Go toolchain, native build or real host starts; the scratch directory is removed and the hold released in finally.
 */
export async function test_plugin_build_child_waits_after_a_lock_wait_keep_held_termination_signals(): Promise<void> {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-held-build-"));
  const listener = (): void => undefined;
  const release = HeldTerminationSignals.hold("SIGINT", listener);
  const afterLockWait = (label: string, child: () => void): void => {
    PluginBuildLockProtocol.sleepSync(1);
    assert.equal(
      process.listeners("SIGINT").includes(listener),
      false,
      `${label}: the lock wait sets the listener aside`,
    );
    child();
    assert.equal(
      process.listeners("SIGINT").includes(listener),
      true,
      `${label}: the child wait runs without the held listener`,
    );
  };
  try {
    // 1-2. The Go tool after a lock wait.
    afterLockWait("go tool", () => {
      const result = spawnGoTool(process.execPath, ["-e", ""], {
        encoding: "utf8",
      });
      assert.equal(result.status, 0, result.stderr);
    });
    if (process.platform === "win32") {
      const wrapper = path.join(root, "go.cmd");
      fs.writeFileSync(wrapper, "@exit /b 0\r\n");
      afterLockWait("go wrapper", () => {
        const result = spawnGoTool(wrapper, ["version"], { encoding: "utf8" });
        assert.equal(result.status, 0, result.stderr);
      });
    }

    // 2. The package helper after a lock wait; it answers no receipt.
    afterLockWait("package helper", () => {
      assert.throws(
        () =>
          SourcePackageArtifacts.seal({
            env: process.env,
            helper: process.execPath,
            outputDir: root,
            sealArgs: ["-e", ""],
          }),
        /invalid receipt/,
      );
    });

    // 3. Installed once after the loop turns.
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(
      process.listeners("SIGINT").filter((entry) => entry === listener).length,
      1,
      "the listener is installed once",
    );
  } finally {
    release();
    fs.rmSync(root, { force: true, recursive: true });
  }
  assert.equal(process.listeners("SIGINT").includes(listener), false);
}
