import assert from "node:assert/strict";
import path from "node:path";

import { EmitOwnershipIndex } from "../../../../packages/ttsc/src/compiler/internal/EmitOwnershipIndex";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies output coverage needs no second array of all names (#3118).
 *
 * 1. Supply 512 recorded outputs and observe derived array allocations during
 *    indexing. Query the first and last physical sources.
 * 2. Include another spelling of the first output. It has the same owner.
 * 3. Add two distinct outputs for that owner. Only its lookup is ambiguous.
 *
 * @evidence contracts/testing.md#behavioral-verification The real index consumes the supplied array and answers physical lookups. Its array species observes projections of the output list.
 * @evidence contracts/testing.md#independent-expectations Each source has a literal numbered writer path. Repeated spellings resolve to one path and added names are distinct.
 * @evidence contracts/testing.md#distinguishing-cases One output, two normalized spellings and three different outputs distinguish deduplication from ambiguous ownership.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary output root and authored records. No compiler or runtime process starts.
 */
export function test_emit_ownership_index_avoids_copying_the_output_list(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-owners-"));
  let arrays = 0;
  class Outputs extends Array<string> {
    constructor(length: number = 0) {
      super(length);
      ++arrays;
    }
  }
  const outputs = new Outputs();
  const emittedSources: Record<string, string[]> = {};
  const source = (i: number) => path.join(root, `m${i}.ts`);
  const output = (i: number) => path.join(root, `m${i}.js`);
  for (let i = 0; i < 512; ++i) {
    outputs.push(`m${i}.js`);
    emittedSources[output(i)] = [source(i)];
  }
  emittedSources[root + path.sep + "." + path.sep + "m0.js"] = [source(0)];
  const create = () =>
    new EmitOwnershipIndex({
      emitDir: root,
      rootDir: root,
      outputs,
      emittedSources,
    });
  const first = create();
  assert.equal(arrays, 1, "copied the entire output list");
  assert.equal(first.findPhysical(source(0)), output(0));
  assert.equal(first.findPhysical(source(511)), output(511));
  for (const name of ["extra.js", "another.js"]) {
    outputs.push(name);
    emittedSources[path.join(root, name)] = [source(0)];
  }
  const next = create();
  assert.equal(arrays, 1);
  assert.throws(() => next.findPhysical(source(0)), /ownership is ambiguous/);
  assert.equal(next.findPhysical(source(511)), output(511));
  assert.equal(first.findPhysical(source(0)), output(0));
}
