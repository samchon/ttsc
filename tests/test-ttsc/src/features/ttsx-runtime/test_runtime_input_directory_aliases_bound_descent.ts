import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { compilerIncludeDirectories } from "../../../../../packages/ttsc/src/compiler/internal/input/compilerIncludeDirectories";
import { walkCompilerDirectories } from "../../../../../packages/ttsc/src/compiler/internal/input/walkCompilerDirectories";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies sibling aliases share descent only under equivalent rules (#3551).
 *
 * 1. Give each level two links to the same next level.
 * 2. Require one pair of listed aliases per level.
 * 3. Exclude a nested path under the first alias and require the second path.
 *
 * @evidence contracts/testing.md#behavioral-verification The compiler include planner drives production traversal over a real graph of junctions.
 * @evidence contracts/testing.md#independent-expectations Four layers each expose two aliases, plus the base and one leaf directory. The literal exclude belongs to one spelling.
 * @evidence contracts/testing.md#distinguishing-cases Counting all listed paths catches both exponential descent and an omitted sibling. A nested exclusion must leave the other alias visible.
 * @evidence contracts/testing.md#execution-ownership One temporary tree supplies all directories and junctions. The unit invokes no external command.
 */
export function test_runtime_input_directory_aliases_bound_descent(): void {
  const root = TestProject.tmpdir("ttsc-aliased-roots-");
  const at = (name: string) => path.join(root, name);
  for (let i = 0; i <= 4; i++) fs.mkdirSync(at(String(i)));
  fs.mkdirSync(at("4/leaf"));
  for (let i = 0; i < 4; i++)
    for (const name of ["a", "b"])
      fs.symlinkSync(at(String(i + 1)), at(`${i}/${name}`), "junction");
  const directories = (exclude: string[]) => {
    const plan = compilerIncludeDirectories([at("tsconfig.json")], [], () => ({
      include: ["0/**/*.ts"],
      exclude,
    }));
    assert.ok(plan);
    return [...walkCompilerDirectories(at("0"), plan.descends)].map(
      ({ directory }) => directory,
    );
  };
  assert.equal(
    directories([]).length,
    10,
    "sibling aliases multiplied the compiler directory walk",
  );
  const restricted = directories(["0/a/a/a/a/leaf"]);
  assert.ok(!restricted.includes(at("0/a/a/a/a/leaf")));
  assert.ok(restricted.includes(at("0/a/a/a/b/leaf")));
}
