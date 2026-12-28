import assert from "node:assert/strict";

import { openIsolatedRecursiveWatch } from "../../../../../packages/unplugin/src/core/observer/openIsolatedRecursiveWatch";
import { openRecursiveWatch } from "../../../../../packages/unplugin/src/core/observer/openRecursiveWatch";
import { selectRecursiveWatch } from "../../../../../packages/unplugin/src/core/observer/selectRecursiveWatch";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { usesWatchBroker } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/usesWatchBroker";
import { usesLinuxWatchHelper } from "../../../../../packages/unplugin/src/core/transform/tracker/linux/usesLinuxWatchHelper";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

/**
 * Verifies each system selects its own watch backend, and a view that is not
 * the host's selects none.
 *
 * A helper process watches the disk of the host. For a view of another system
 * or with a watch of its own, its silence would speak about the wrong files.
 *
 * 1. Ask both backend predicates for four systems and four filesystem views.
 * 2. Ask which opener an observer uses on each system.
 *
 * @evidence contracts/testing.md#behavioral-verification The predicates and the selector of the openers answer for each authored system and view.
 * @evidence contracts/testing.md#independent-expectations Windows and macOS keep their watches in a separate process, and every other system uses the Linux helper's path. The table states it in literals.
 * @evidence contracts/testing.md#distinguishing-cases Four systems against the host's view, the same view with its system named, a foreign view and a supplied watch.
 * @evidence contracts/testing.md#execution-ownership One in-process unit that passes each system as an argument. It opens no watch.
 */
export function test_each_system_selects_its_watch_backend(): void {
  const native = DEFAULT_FILESYSTEM_OPERATIONS;
  const supplied: TtscTransformFilesystemOperations = {
    ...native,
    watch: () => ({ close: () => undefined }),
  };
  const ledger = new TestFailureLedger();
  for (const [platform, broker] of [
    ["win32", true],
    ["darwin", true],
    ["linux", false],
    ["freebsd", false],
  ] as const) {
    const foreign = platform === "linux" ? "win32" : "linux";
    for (const [name, view, brokered, linux] of [
      ["host view", native, broker, !broker],
      ["named host view", { ...native, platform }, broker, !broker],
      ["foreign view", { ...native, platform: foreign }, false, false],
      ["supplied watch", supplied, false, false],
    ] as const)
      ledger.row(`${platform}: ${name}`, () => {
        assert.equal(usesWatchBroker(view, platform), brokered, "the broker");
        assert.equal(usesLinuxWatchHelper(view, platform), linux, "the helper");
      });
    ledger.row(`${platform}: observer`, () =>
      assert.equal(
        selectRecursiveWatch(platform),
        broker ? openIsolatedRecursiveWatch : openRecursiveWatch,
      ),
    );
  }
  ledger.throwIfFailed("the backend of a watch");
}
