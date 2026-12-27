import assert from "node:assert/strict";

import { goBridgeTestModules } from "../../../../../config/goBridgeTestModules";

/**
 * Verifies that Go unit discovery reaches each tested bridge module (#3455).
 *
 * 1. Nest a tested module under each of a tested and an untested parent.
 * 2. Include an untested module, an unrelated package and repeated tests.
 * 3. Reverse the listing so manifests can precede or follow their tests.
 *
 * @evidence contracts/testing.md#behavioral-verification The selector used by both vet and the guarded runner receives an authored list of paths.
 * @evidence contracts/testing.md#independent-expectations Each go.mod stops its parent's recursive Go pattern. Only modules with their own tests need a command.
 * @evidence contracts/testing.md#distinguishing-cases A nested module can be the only one with tests. Two packages in one module share a command. A bridge test outside a nested module belongs to the main pattern.
 * @evidence contracts/testing.md#execution-ownership The TypeScript unit calls the selector in memory. CI owns Git discovery and Go execution.
 */
export function test_go_units_find_nested_bridge_modules(): void {
  const root = "packages/ttsc/bridge";
  const paths = [
    `${root}/outer/go.mod`,
    `${root}/outer/nested/test/name_test.go`,
    `${root}/outer/nested/go.mod`,
    `${root}/other/go.mod`,
    `${root}/other/a_test.go`,
    `${root}/other/b_test.go`,
    `${root}/other/sub/c_test.go`,
    `${root}/other/sub/c_test.go`,
    `${root}/other/nested/go.mod`,
    `${root}/other/nested/d_test.go`,
    `${root}/empty/go.mod`,
    `${root}/empty/file.go`,
    `${root}/standalone_test.go`,
    "packages/lint/go.mod",
    "packages/lint/a_test.go",
  ];
  for (const listing of [paths, [...paths].reverse()])
    assert.deepEqual(goBridgeTestModules(listing).sort(), [
      `${root}/other`,
      `${root}/other/nested`,
      `${root}/outer/nested`,
    ]);
}
