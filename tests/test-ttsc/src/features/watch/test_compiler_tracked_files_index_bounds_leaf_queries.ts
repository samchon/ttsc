import assert from "node:assert/strict";

import { createProjectInputPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createProjectInputPathIdentityContext";
import { CompilerTrackedFilesIndex } from "../../../../../packages/ttsc/src/launcher/internal/watch/CompilerTrackedFilesIndex";

/**
 * Verifies a removed leaf costs one candidate check (#3116).
 *
 * 1. Query 128 leaves of a 512-member program. Count both full enumerations
 *    and containment comparisons.
 * 2. Add descendants, case collisions and Unicode names. Compare each answer
 *    with an independent walk under unknown case authority.
 * 3. Retire those entries and check the leaf cost again.
 *
 * @evidence contracts/testing.md#behavioral-verification The real index is built, revised and queried with measured input operations.
 * @evidence contracts/testing.md#independent-expectations Literal leaves identify themselves. A full lexical walk gives the applicable candidates in ambiguous cases.
 * @evidence contracts/testing.md#distinguishing-cases A folded key can refer to a leaf, a directory or both. A Unicode spelling can also be eligible.
 * @evidence contracts/testing.md#execution-ownership All paths, membership and case answers are supplied in memory.
 */
export function test_compiler_tracked_files_index_bounds_leaf_queries(): void {
  let walks = 0;
  class Members extends Map<string, string> {
    override values() {
      ++walks;
      return super.values();
    }
  }
  const files = new Members();
  const leaves = Array.from({ length: 512 }, (_, i) => `/src/f${i}.ts`);
  for (const file of leaves) files.set(file, file);
  let index = CompilerTrackedFilesIndex.create(files, "linux");
  const identities = createProjectInputPathIdentityContext({
    caseSensitive: () => undefined,
    platform: "linux",
    realpath: (file) => file,
  });
  const checkLeaves = () => {
    walks = 0;
    let comparisons = 0;
    const measured = {
      ...identities,
      lexicalIsWithin: (root: string, file: string) => {
        ++comparisons;
        return identities.lexicalIsWithin(root, file);
      },
    };
    for (const leaf of leaves.slice(0, 128))
      assert.deepEqual(
        CompilerTrackedFilesIndex.membersWithin(index, files, leaf, measured),
        [leaf],
      );
    assert.deepEqual([walks, comparisons], [0, 128], "scanned every sibling");
  };
  checkLeaves();
  for (const extra of [
    ["/src/F0.ts/child.ts"],
    ["/src/F0.ts"],
    ["/src/한글.ts"],
  ]) {
    for (const file of extra) files.set(file, file);
    index = CompilerTrackedFilesIndex.revise(index, files, extra, []);
    for (const name of ["/src/f0.ts", "/src", "/src/other.ts"])
      assert.deepEqual(
        CompilerTrackedFilesIndex.membersWithin(index, files, name, identities),
        [...files.values()].filter((f) => identities.lexicalIsWithin(name, f)),
      );
    for (const file of extra) files.delete(file);
    index = CompilerTrackedFilesIndex.revise(index, files, [], extra);
    checkLeaves();
  }
}
