import assert from "node:assert/strict";
import path from "node:path";

import { createTransformCacheKey } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheKey";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies cache-key generation resolves config and root identities through the
 * supplied filesystem view rather than unconditionally reading the host OS.
 *
 * `transformTtsc` accepts a cache backed by an isolated filesystem capability
 * table, yet `createTransformCacheKey` created a default host path-identity
 * context instead of using that cache's filesystem. Two lexical spellings that
 * an injected filesystem view resolves to the same physical target therefore
 * produced distinct keys, while two spellings kept separate by a case-sensitive
 * view could collide on a case-insensitive host.
 *
 * 1. Build an injected filesystem view whose `realpath` maps two lexical config
 *    spellings to one shared physical target.
 * 2. Assert `createTransformCacheKey` with that `filesystem` yields identical keys
 *    for both spellings, while a separate package config stays distinct.
 * 3. Build a case-sensitive injected view for two case-differing spellings and
 *    assert their cache keys stay distinct on every host OS.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls createTransformCacheKey with injected filesystem capability tables whose realpath and case-sensitivity responses define distinct and aliased identities, asserting exact key equality and separation.
 * @evidence contracts/testing.md#independent-expectations Injected realpath targets and explicit boolean case-sensitivity predicates independently establish which paths share physical identity without reading host OS case rules or production internals.
 * @evidence contracts/testing.md#distinguishing-cases Aliased lexical spellings mapping to one physical config contrast with a sibling package config and with case-differing missing paths under an explicitly case-sensitive view.
 * @evidence contracts/testing.md#execution-ownership Synchronous source unit invoking createTransformCacheKey in-process over temporary paths and injected capability objects without spawning a compiler or bundler host.
 */
export function test_cache_key_follows_supplied_filesystem_view(): void {
  const root = TestProject.tmpdir("ttsc-cache-key-fs-");
  const canonical = path.join(root, "physical", "tsconfig.json");
  const aliasA = path.join(root, "link-a", "tsconfig.json");
  const aliasB = path.join(root, "link-b", "tsconfig.json");
  const sibling = path.join(root, "sibling", "tsconfig.json");
  const physicalRoot = path.dirname(canonical);

  const aliasedFilesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    realpath: (target: string) => {
      const resolved = path.resolve(target);
      if (resolved === aliasA || resolved === aliasB) return canonical;
      if (
        resolved === path.dirname(aliasA) ||
        resolved === path.dirname(aliasB)
      ) {
        return physicalRoot;
      }
      return resolved;
    },
  };

  const base = {
    aliasPaths: {},
    compilerOptions: {},
    compilerEnvironment: {},
    filesystem: aliasedFilesystem,
  };
  const keyA = createTransformCacheKey({ ...base, tsconfig: aliasA });
  const keyB = createTransformCacheKey({ ...base, tsconfig: aliasB });
  const keySibling = createTransformCacheKey({ ...base, tsconfig: sibling });

  assert.equal(
    keyA,
    keyB,
    "two spellings mapped to the same physical target by the supplied filesystem must share a cache key",
  );
  assert.notEqual(
    keyA,
    keySibling,
    "distinct package configs must keep separate cache keys",
  );

  // Case-sensitive injected view keeps case-differing absent paths distinct even on Windows/macOS.
  const caseSensitiveFilesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    caseSensitive: () => true,
    realpath: (target: string) => {
      const error = Object.assign(new Error("ENOENT"), { code: "ENOENT" });
      if (path.resolve(target) !== path.resolve(root)) throw error;
      return path.resolve(root);
    },
  };
  const upperKey = createTransformCacheKey({
    aliasPaths: {},
    compilerOptions: {},
    compilerEnvironment: {},
    filesystem: caseSensitiveFilesystem,
    tsconfig: path.join(root, "PkgA", "tsconfig.json"),
  });
  const lowerKey = createTransformCacheKey({
    aliasPaths: {},
    compilerOptions: {},
    compilerEnvironment: {},
    filesystem: caseSensitiveFilesystem,
    tsconfig: path.join(root, "pkga", "tsconfig.json"),
  });
  assert.notEqual(
    upperKey,
    lowerKey,
    "case-sensitive filesystem view must keep case-differing config keys distinct",
  );
}
