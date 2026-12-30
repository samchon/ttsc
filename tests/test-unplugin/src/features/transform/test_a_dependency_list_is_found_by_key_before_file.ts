import assert from "node:assert/strict";
import path from "node:path";

import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { selectDependencyEntries } from "../../../../../packages/unplugin/src/core/transform/envelope/selectDependencyEntries";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the dependencies of a module are found by its project key first and
 * by the identity of its file second, with one index for all modules.
 *
 * A producer may name a module by another spelling, and only an index over
 * every key finds it. An index for each module makes one build quadratic.
 *
 * 1. Name one module by its absolute path and by its project key, and assert the
 *    list of the key is taken without a look at the other keys.
 * 2. Find another module by its absolute path, twice.
 * 3. Ask for a name every object inherits, and without any record.
 *
 * @evidence contracts/testing.md#behavioral-verification selectDependencyEntries answers over an authored record whose enumerations are counted.
 * @evidence contracts/testing.md#independent-expectations Each list has a name of its own, so the answer shows which key was taken. One index holds every key, so one enumeration is enough.
 * @evidence contracts/testing.md#distinguishing-cases A key against a spelling of the same file, a first against a second lookup, and a declared name against an inherited one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary folder. No compiler runs.
 */
export function test_a_dependency_list_is_found_by_key_before_file(): void {
  const projectRoot = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-dependency-lookup-"),
  );
  const main = path.join(projectRoot, "src", "main.ts");
  const other = path.join(projectRoot, "src", "other.ts");
  let enumerations = 0;
  const dependencies = new Proxy<Record<string, string[]>>(
    {
      [main]: ["alias.d.ts"],
      "src/main.ts": ["exact.d.ts"],
      [other]: ["other.d.ts"],
    },
    {
      ownKeys: (target) => {
        ++enumerations;
        return Reflect.ownKeys(target);
      },
    },
  );
  const state = envelopeDerivation({
    projectRoot,
    result: { type: "success", typescript: {} },
  });
  const select = (file: string, declared?: Record<string, string[]>) =>
    selectDependencyEntries(state, { file, projectRoot }, declared);
  assert.deepEqual(select(main, dependencies), ["exact.d.ts"]);
  assert.equal(enumerations, 0, "an exact key needs no index");
  assert.deepEqual(select(other, dependencies), ["other.d.ts"]);
  assert.deepEqual(select(other, dependencies), ["other.d.ts"]);
  assert.equal(
    select(path.join(projectRoot, "constructor"), dependencies),
    undefined,
    "an inherited member declares nothing",
  );
  assert.equal(enumerations, 1, "every file shares one index");
  assert.equal(select(main), undefined);
}
