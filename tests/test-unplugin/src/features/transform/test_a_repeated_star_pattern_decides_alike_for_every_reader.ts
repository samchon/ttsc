import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { isProjectWalkPath } from "../../../../../packages/unplugin/src/core/transform/project/isProjectWalkPath";
import { reportsProgramMembership } from "../../../../../packages/unplugin/src/core/transform/project/reportsProgramMembership";
import { walkProjectInputs } from "../../../../../packages/unplugin/src/core/transform/project/walkProjectInputs";
import { matchesCachedSource } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedSource";
import { selectReferencedProject } from "../../../../../packages/unplugin/src/core/tsconfig/selectReferencedProject";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies the walk, the event, the kept generation and the choice of a project
 * all follow one `include` pattern with many stars.
 *
 * Each of them asks the pattern by itself. If one of them answered otherwise, a
 * file would be compiled by one project and watched by another one.
 *
 * 1. Include a pattern of twelve stars, and plant a file it takes beside one that
 *    misses it by a letter.
 * 2. Ask the walk, its predicate, the event and the references of a solution.
 * 3. Ask the kept generation about the missed file, before and after an edit of
 *    the taken one, and once the edit is undone.
 *
 * @evidence contracts/testing.md#behavioral-verification The five readers run through their own entry points over one real project and the policy read from its config.
 * @evidence contracts/testing.md#independent-expectations The names were written to end in the pattern's last letter or not, so the test knows which one it takes. A module outside the program has no output, whatever its text is.
 * @evidence contracts/testing.md#distinguishing-cases A taken against a missed name, a reference that declines both, and a member as recorded, edited and restored.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project. The kept generation is written by the test, and no compiler runs.
 */
export function test_a_repeated_star_pattern_decides_alike_for_every_reader(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-many-stars-"));
  const taken = `src/${"a".repeat(30)}b.ts`;
  const missed = `src/${"a".repeat(30)}.ts`;
  const source = "export const value = 1;\n";
  TestProject.writeFiles(root, {
    [taken]: source,
    [missed]: "export const unrelated = 1;\n",
    "tsconfig.json": JSON.stringify({
      include: [`src/${"*a".repeat(12)}b.ts`],
    }),
    "declines.json": JSON.stringify({
      include: [`src/${"*a".repeat(12)}z.ts`],
    }),
    "solution.json": JSON.stringify({
      files: [],
      references: [{ path: "./declines.json" }, { path: "./tsconfig.json" }],
    }),
  });
  const cached = observeValidationUnitGeneration(root, {
    type: "success",
    typescript: { [taken]: source },
  });
  const policy = cached.membershipPolicy;
  const solution = path.join(root, "solution.json");
  const declines = path.join(root, "declines.json");
  const ledger = new TestFailureLedger();
  ledger.row("the walk", () =>
    assert.deepEqual(
      walkProjectInputs(root, DEFAULT_FILESYSTEM_OPERATIONS, policy).files,
      [path.join(root, taken)],
    ),
  );
  for (const [name, file, expected, project] of [
    ["the taken file", path.join(root, taken), true, "tsconfig.json"],
    ["the missed file", path.join(root, missed), false, "solution.json"],
  ] as const) {
    ledger.row(`${name}: the predicate of the walk`, () =>
      assert.equal(
        isProjectWalkPath(
          root,
          file,
          undefined,
          DEFAULT_FILESYSTEM_OPERATIONS,
          policy,
        ),
        expected,
      ),
    );
    ledger.row(`${name}: an event`, () =>
      assert.equal(
        reportsProgramMembership(
          root,
          file,
          path.basename(file),
          policy,
          DEFAULT_FILESYSTEM_OPERATIONS,
        ),
        expected,
      ),
    );
    ledger.row(`${name}: the project of a solution`, () => {
      const selection = selectReferencedProject(file, solution);
      assert.equal(selection.tsconfig, path.join(root, project));
      assert.ok(selection.consulted.includes(declines), "it was asked first");
    });
  }
  for (const [name, text, kept] of [
    ["the recorded member", source, true],
    ["an edited member", "export const value = 2;\n", false],
    ["a restored member", source, true],
  ] as const)
    ledger.row(`the kept generation beside ${name}`, () => {
      fs.writeFileSync(path.join(root, taken), text);
      const file = path.join(root, missed);
      assert.equal(
        matchesCachedSource(
          cached,
          file,
          fs.readFileSync(file, "utf8"),
          undefined,
        ),
        kept,
      );
    });
  ledger.throwIfFailed("the readers of one include pattern");
}
