import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { TtscInputLocations } from "../../../../../packages/unplugin/src/core/transform/validation/TtscInputLocations";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the link of a project gives no input below it a link of its own, and
 * an input beside the project has one (samchon/ttsc#2708).
 *
 * An input with a link of its own is resolved again on each delivery. When the
 * link of the project counts for all of them, every source costs that query.
 *
 * 1. Reach a project through a link.
 * 2. Ask about a source, a file in a folder whose name begins with two dots, and
 *    one beside the project.
 *
 * @evidence contracts/testing.md#behavioral-verification TtscInputLocations answers for recorded names and their real paths.
 * @evidence contracts/testing.md#independent-expectations The test made one link, at the project. The names below it follow that link, and the one beside it does not.
 * @evidence contracts/testing.md#distinguishing-cases Two dots that begin a folder's name against two dots that leave the project.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary folder and a link to it. No compiler runs.
 */
export function test_an_input_below_a_linked_project_needs_no_resolution(): void {
  const physical = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-linked-inputs-"),
  );
  const linked = path.join(TestProject.tmpdir("ttsc-link-"), "project");
  fs.symlinkSync(
    physical,
    linked,
    process.platform === "win32" ? "junction" : "dir",
  );
  const locations = new TtscInputLocations({
    projectRoot: linked,
    result: { diagnostics: [], type: "failure", typescript: {} },
  } as unknown as TtscCachedProjectTransform);
  const ledger = new TestFailureLedger();
  for (const [file, ownLink] of [
    ["src/main.ts", false],
    ["..shared/main.ts", false],
    ["../beside/main.ts", true],
  ] as const)
    ledger.row(file, () =>
      assert.equal(
        locations.linked(path.join(linked, file), path.join(physical, file)),
        ownLink,
      ),
    );
  ledger.throwIfFailed("the links of recorded inputs");
}
