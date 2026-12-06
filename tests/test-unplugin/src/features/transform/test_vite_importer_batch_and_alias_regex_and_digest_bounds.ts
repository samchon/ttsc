import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createAliasPaths } from "../../../../../packages/unplugin/src/core/transform/alias/createAliasPaths";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { BoundedMap } from "../../../../../packages/unplugin/src/core/transform/utils/BoundedMap";
import { matchesCachedExternalInputs } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedExternalInputs";
import type { ViteDevServerLike } from "../../../../../packages/unplugin/src/core/vite/ViteDevServerLike";
import type { ViteModuleNodeLike } from "../../../../../packages/unplugin/src/core/vite/ViteModuleNodeLike";
import { invalidateImporters } from "../../../../../packages/unplugin/src/core/vite/invalidateImporters";
import { reloadImporters } from "../../../../../packages/unplugin/src/core/vite/reloadImporters";
import { TestProject } from "../../../../utils/src/TestProject";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies Vite importer invalidation/reload scans `fileToModulesMap` at most
 * once per graph per call, `createAliasPaths` preserves stateful `g`/`y` regex
 * shadowing without mutating caller `lastIndex`, and `BoundedMap` enforces LRU
 * eviction bounds.
 *
 * When a shared type or config edit affects `I` importers whose spellings miss
 * `getModulesByFile`, scanning `fileToModulesMap` with a fresh identity context
 * per importer performed `O(I * G)` native path-identity lookups. Indexing the
 * graph once lazily on the first miss reduces fallback work to `O(G + I)` per
 * graph per synchronous call while keeping zero cross-call retention.
 *
 * 1. Create a module graph with a counting `fileToModulesMap` and 8 affected
 *    importers whose `getModulesByFile` misses; call `invalidateImporters` and
 *    `reloadImporters` and assert each iterates `fileToModulesMap` once while
 *    delivering all 8 nodes, and 0 times when `getModulesByFile` hits.
 * 2. Translate aliases preceded by stateful `/^@legacy/g` and `/^@sticky/y` RegExp
 *    declarations and assert every matching string alias is shadowed while
 *    caller `lastIndex` remains 0 and non-matching aliases translate.
 * 3. Exercise `BoundedMap.touch` and `BoundedMap.set` across promotion,
 *    oldest-first eviction, stored `undefined` values and zero-cap clearing.
 * 4. Call `matchesCachedExternalInputs` when the first of five external inputs has
 *    changed and assert it returns `{ matches: false, signatures: {} }`
 *    immediately without probing the four remaining external files.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls invalidateImporters, reloadImporters, createAliasPaths, BoundedMap and matchesCachedExternalInputs against real temporary files and counting observers, asserting exact graph scan counts, delivered nodes, regex shadowing, LRU retention and early mismatch short-circuiting.
 * @evidence contracts/testing.md#independent-expectations Literal file lists, node identities, regex patterns, LRU sequences and first-mismatch probe counts independently define expected scan counts (1 on miss, 0 on hit), shadowed keys, eviction order and zero probes on trailing external inputs.
 * @evidence contracts/testing.md#distinguishing-cases Fallback misses across multiple importers contrast with exact-hit fast paths; stateful g/y regexes contrast with non-matching string aliases; touched entries and undefined values contrast with untouched evicted entries and zero cap; early external mismatch contrasts with scanning trailing inputs.
 * @evidence contracts/testing.md#execution-ownership In-process source unit operating over temporary files and structural ViteDevServerLike objects without starting a Vite dev server or native compiler.
 */
export async function test_vite_importer_batch_and_alias_regex_and_digest_bounds(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-vite-batch-index-"),
  );
  const files: string[] = [];
  for (let i = 0; i < 12; i += 1) {
    const file = path.join(root, `mod${i}.ts`);
    fs.writeFileSync(file, `export const v = ${i};\n`);
    files.push(file);
  }
  const nodes = files.map((file, i) => ({ id: i, file }) as ViteModuleNodeLike);

  let fallbackIterations = 0;
  class CountingModuleMap extends Map<string, Set<ViteModuleNodeLike>> {
    public override [Symbol.iterator](): MapIterator<
      [string, Set<ViteModuleNodeLike>]
    > {
      fallbackIterations += 1;
      return super[Symbol.iterator]();
    }
  }
  const map = new CountingModuleMap(
    files.map((file, i) => [file, new Set([nodes[i]!])]),
  );
  const affected = new Set(files.slice(0, 8));

  // 1a. invalidateImporters scans fileToModulesMap at most once when all 8 miss exact lookup.
  const invalidated: ViteModuleNodeLike[] = [];
  const missServer: ViteDevServerLike = {
    moduleGraph: {
      getModulesByFile: () => undefined,
      fileToModulesMap: map,
      invalidateModule: (node) => {
        invalidated.push(node);
      },
    },
  };
  invalidateImporters(missServer, affected);
  assert.equal(
    fallbackIterations,
    1,
    "invalidateImporters must scan fileToModulesMap at most once per graph across all missing importers",
  );
  assert.deepEqual(invalidated, nodes.slice(0, 8));

  // 1b. reloadImporters also scans fileToModulesMap at most once across all 8 missing importers.
  fallbackIterations = 0;
  const reloaded: ViteModuleNodeLike[] = [];
  const reloadServer: ViteDevServerLike = {
    moduleGraph: {
      getModulesByFile: () => undefined,
      fileToModulesMap: map,
    },
    reloadModule: async (node) => {
      reloaded.push(node);
    },
  };
  reloadImporters(reloadServer, affected);
  await new Promise((resolve) => setTimeout(resolve, 20));
  assert.equal(
    fallbackIterations,
    1,
    "reloadImporters must scan fileToModulesMap at most once per graph across all missing importers",
  );
  assert.deepEqual(reloaded, nodes.slice(0, 8));

  // 1c. Exact hits never scan fileToModulesMap at all.
  fallbackIterations = 0;
  const exactInvalidated: ViteModuleNodeLike[] = [];
  const exactServer: ViteDevServerLike = {
    moduleGraph: {
      getModulesByFile: (file) =>
        map.get(path.resolve(file.replace(/\//g, path.sep))),
      fileToModulesMap: map,
      invalidateModule: (node) => {
        exactInvalidated.push(node);
      },
    },
  };
  invalidateImporters(exactServer, affected);
  assert.equal(
    fallbackIterations,
    0,
    "exact getModulesByFile hits must never scan fileToModulesMap",
  );
  assert.deepEqual(exactInvalidated, nodes.slice(0, 8));

  // 2. createAliasPaths preserves stateful g/y regex shadowing without mutating caller lastIndex.
  const target = path.resolve(root, "src").replace(/\\/g, "/");
  const globalRegex = /^@legacy/g;
  const stickyRegex = /^@sticky/y;
  const translated = createAliasPaths([
    { find: globalRegex, replacement: target },
    { find: stickyRegex, replacement: target },
    { find: "@legacy/a", replacement: target },
    { find: "@legacy/b", replacement: target },
    { find: "@legacy/c", replacement: target },
    { find: "@sticky/x", replacement: target },
    { find: "@sticky/y", replacement: target },
    { find: "@ok", replacement: target },
  ]);
  assert.equal(translated["@legacy/a"], undefined);
  assert.equal(translated["@legacy/b"], undefined);
  assert.equal(translated["@legacy/c"], undefined);
  assert.equal(translated["@sticky/x"], undefined);
  assert.equal(translated["@sticky/y"], undefined);
  assert.deepEqual(translated["@ok"], [target]);
  assert.deepEqual(translated["@ok/*"], [`${target}/*`]);
  assert.equal(
    globalRegex.lastIndex,
    0,
    "caller global RegExp lastIndex must remain untouched",
  );
  assert.equal(
    stickyRegex.lastIndex,
    0,
    "caller sticky RegExp lastIndex must remain untouched",
  );

  // 3. BoundedMap LRU promotion, undefined values, eviction, and zero cap.
  const lru = new Map<string, number | undefined>();
  BoundedMap.set(lru, "a", 1, 2);
  BoundedMap.set(lru, "b", undefined, 2);
  assert.equal(BoundedMap.touch(lru, "a"), 1);
  BoundedMap.set(lru, "c", 3, 2);
  assert.deepEqual([...lru.keys()], ["a", "c"]);
  assert.equal(BoundedMap.touch(lru, "missing"), undefined);
  assert.equal(lru.has("missing"), false);
  BoundedMap.set(lru, "d", 4, 0);
  assert.equal(lru.size, 0);

  // 4. matchesCachedExternalInputs short-circuits on the first mismatch without probing remaining inputs.
  const fixture = createCachedDeliveryUnitFixture();
  try {
    const projectRoot = path.dirname(path.dirname(fixture.file));
    const depDir = path.join(projectRoot, "node_modules", "short-circuit");
    fs.mkdirSync(depDir, { recursive: true });
    const deps = Array.from({ length: 5 }, (_, index) => {
      const file = path.join(depDir, `dep${index}.d.ts`);
      fs.writeFileSync(file, `export declare const d${index}: number;\n`);
      return file;
    });
    const touched = new Set<string>();
    const filesystem = transformFilesystem(
      createTtscTransformCache({
        readFile(file) {
          if (deps.includes(file)) touched.add(file);
          return fs.readFileSync(file);
        },
        lstat(file) {
          if (deps.includes(file)) touched.add(file);
          return fs.lstatSync(file, { bigint: true });
        },
        stat(file) {
          if (deps.includes(file)) touched.add(file);
          return fs.statSync(file);
        },
        statBigInt(file) {
          if (deps.includes(file)) touched.add(file);
          return fs.statSync(file, { bigint: true });
        },
      }),
    );
    const result = { ...fixture.good.result };
    TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
    const cached = observeValidationUnitGeneration(projectRoot, result);
    cached.externalInputPaths = [...deps];
    cached.externalInputHashes = Object.fromEntries(
      deps.map((file) => [file, "stale-digest"]),
    );
    const outcome = matchesCachedExternalInputs(cached);
    assert.deepEqual(outcome, { matches: false, signatures: {} });
    assert.deepEqual(
      [...touched],
      [deps[0]!],
      "first mismatch must stop without probing trailing external inputs",
    );
  } finally {
    fixture.dispose();
  }
}
