import assert from "node:assert/strict";
import path from "node:path";

import { searchedReferencedProjects } from "../../../../../packages/unplugin/src/core/tsconfig/searchedReferencedProjects";

/**
 * @evidence contracts/testing.md#behavioral-verification Count selection reads in the reference traversal used by Metro.
 * @evidence contracts/testing.md#independent-expectations Every config is a root except the shared leaf.
 * @evidence contracts/testing.md#distinguishing-cases A cycle in a chain longer than the selection cache must terminate and retain the external leaf.
 * @evidence contracts/testing.md#execution-ownership The injected reader owns the in-memory graph.
 */
export function test_reference_forest_validates_each_config_once(): void {
  const roots = Array.from({ length: 257 }, (_, i) => path.resolve(String(i)));
  const leaf = path.resolve("leaf");
  const edges = new Map(roots.map((root, i) => [root, [roots[i + 1] ?? leaf]]));
  edges.set(leaf, [roots[0]!]);
  let reads = 0;
  const result = searchedReferencedProjects(roots, (config) => {
    reads++;
    return { references: edges.get(config)! };
  });
  assert.equal(reads, 258);
  assert.deepEqual(result, [leaf]);
}
