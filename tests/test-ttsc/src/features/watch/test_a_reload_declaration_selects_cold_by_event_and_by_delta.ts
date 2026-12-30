import assert from "node:assert/strict";
import path from "node:path";

import { projectInputReloadEventShouldNotify } from "../../../../../packages/ttsc/src/launcher/internal/watch/projectInputReloadEventShouldNotify";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a declaration that selects plugins loads them again whether an event
 * names it or only its content moved.
 *
 * A watch can lose the name of an entry, and then only the content tells. An
 * input that is data for a rule must not load anything again.
 *
 * 1. Name a reload file, and an entry directly in a reload directory.
 * 2. Name nothing, and find such an entry changed, or a file that is only data.
 *
 * @evidence contracts/testing.md#behavioral-verification The production classifier answers for each event.
 * @evidence contracts/testing.md#independent-expectations The case declares which paths select plugins, and states each answer beside its event.
 * @evidence contracts/testing.md#distinguishing-cases Named events stand beside deltas without a name, and declarations that select beside one that is data.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over spellings below a temporary directory; no topology or watcher starts.
 */
export function test_a_reload_declaration_selects_cold_by_event_and_by_delta(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.tmpdir("ttsc-reload-declaration-");
  const reloadFile = path.join(root, "config", "lint.config.json");
  const reloadDirectory = path.join(root, "config-deps");
  for (const [name, event, expected] of [
    ["a reload file by name", { changed: reloadFile, changedInputs: [] }, true],
    [
      "an entry of a reload directory by name",
      { changed: path.join(reloadDirectory, "new-package"), changedInputs: [] },
      true,
    ],
    [
      "an entry of a reload directory by its delta",
      { changedInputs: [path.join(reloadDirectory, "package.json")] },
      true,
    ],
    [
      "data by its delta",
      { changedInputs: [path.join(root, "docs", "spec.md")] },
      false,
    ],
  ] as const)
    ledger.row(name, () =>
      assert.equal(
        projectInputReloadEventShouldNotify({
          ...event,
          reloadDirectories: [reloadDirectory],
          reloadFiles: [reloadFile],
        }),
        expected,
      ),
    );
  ledger.throwIfFailed("a declaration was put into the wrong lane");
}
