import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pluginSourceDigest } from "ttsc/plugin-source";

import { createAliasPaths } from "../../../../../packages/unplugin/src/core/transform/alias/createAliasPaths";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { refreshFilesystemClockReference } from "../../../../../packages/unplugin/src/core/transform/clock/refreshFilesystemClockReference";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { pluginSourceFilesDigest } from "../../../../../packages/unplugin/src/core/transform/inputs/pluginSourceFilesDigest";
import { BoundedMap } from "../../../../../packages/unplugin/src/core/transform/utils/BoundedMap";
import { matchesCachedExternalInputs } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedExternalInputs";
import type { ViteDevServerLike } from "../../../../../packages/unplugin/src/core/vite/ViteDevServerLike";
import type { ViteModuleNodeLike } from "../../../../../packages/unplugin/src/core/vite/ViteModuleNodeLike";
import { invalidateImporters } from "../../../../../packages/unplugin/src/core/vite/invalidateImporters";
import { reloadImporters } from "../../../../../packages/unplugin/src/core/vite/reloadImporters";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies Vite importer invalidation/reload scans `fileToModulesMap` at most
 * once per graph per call, `createAliasPaths` preserves stateful `g`/`y` regex
 * shadowing without mutating caller `lastIndex`, `BoundedMap` and
 * `pluginSourceFilesDigest` enforce LRU eviction bounds, and
 * `matchesCachedExternalInputs` short-circuits immediately on mismatch.
 *
 * When a shared type or config edit affects `I` importers whose spellings miss
 * `getModulesByFile`, scanning `fileToModulesMap` with a fresh identity context
 * per importer performed `O(I * G)` native path-identity lookups. Indexing the
 * graph once lazily on the first miss reduces fallback work to `O(G + I)` per
 * graph per synchronous call while keeping zero cross-call retention.
 *
 * 1. Create a module graph with a counting `fileToModulesMap` and 8 affected
 *    importers whose `getModulesByFile` misses; call `invalidateImporters` and
 *    `reloadImporters` (awaiting deterministic callback completion) and assert
 *    each iterates `fileToModulesMap` once while delivering all 8 nodes, and 0
 *    times when `getModulesByFile` hits.
 * 2. Translate aliases preceded by stateful `/^@legacy/g` and `/^@sticky/y` RegExp
 *    declarations and assert every matching string alias is shadowed while
 *    caller `lastIndex` remains 0 and non-matching aliases translate.
 * 3. Exercise `BoundedMap.touch` and `BoundedMap.set` across promotion,
 *    oldest-first eviction, stored `undefined` values, zero/negative/`NaN`/
 *    fractional caps, and call `pluginSourceFilesDigest` across 130 directories
 *    to verify its 128-entry LRU eviction evicts untouched oldest directories
 *    while preserving recently touched directories.
 * 4. Call `matchesCachedExternalInputs` when the first of five external inputs has
 *    changed and assert it returns `{ matches: false, signatures: {} }`
 *    immediately without probing trailing external files or recapturing a
 *    post-mismatch metadata signature.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls invalidateImporters, reloadImporters, createAliasPaths, BoundedMap, pluginSourceFilesDigest and matchesCachedExternalInputs against real temporary files and counting observers, asserting exact graph scan counts, delivered nodes, regex shadowing, LRU retention, 128-entry digest eviction and early mismatch short-circuiting.
 * @evidence contracts/testing.md#independent-expectations Literal file lists, node identities, regex patterns, LRU sequences, ttsc pluginSourceDigest byte hashes and first-mismatch probe counts independently define expected scan counts (1 on miss, 0 on hit), shadowed keys, eviction order and zero trailing or post-mismatch metadata probes.
 * @evidence contracts/testing.md#distinguishing-cases Fallback misses across multiple importers contrast with exact-hit fast paths; stateful g/y regexes contrast with non-matching string aliases; touched entries, undefined values and fractional/NaN/negative/zero caps contrast with untouched evicted entries; evicted vs touched plugin source directories contrast under held metadata; early external mismatch contrasts with post-mismatch signature recapture and trailing probes.
 * @evidence contracts/testing.md#execution-ownership In-process source unit operating over temporary files and structural ViteDevServerLike objects without starting a Vite dev server, Go toolchain or native compiler.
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
  let resolveReloads!: () => void;
  const allReloaded = new Promise<void>((resolve) => {
    resolveReloads = resolve;
  });
  const reloadServer: ViteDevServerLike = {
    moduleGraph: {
      getModulesByFile: () => undefined,
      fileToModulesMap: map,
    },
    reloadModule: async (node) => {
      reloaded.push(node);
      if (reloaded.length === affected.size) resolveReloads();
    },
  };
  reloadImporters(reloadServer, affected);
  await allReloaded;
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

  // 3a. BoundedMap LRU promotion, undefined values, eviction, and non-positive/NaN/fractional caps.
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
  BoundedMap.set(lru, "x", 10, 2);
  BoundedMap.set(lru, "y", 20, -1);
  assert.equal(
    lru.size,
    0,
    "negative cap must clear the map instead of retaining entries",
  );
  BoundedMap.set(lru, "x", 10, 2);
  BoundedMap.set(lru, "y", 20, Number.NaN);
  assert.equal(
    lru.size,
    0,
    "NaN cap must clear the map instead of growing unboundedly",
  );
  BoundedMap.set(lru, "x", 10, 2);
  BoundedMap.set(lru, "y", 20, 0.5);
  assert.equal(lru.size, 0, "fractional cap below 1 must floor to 0 and clear");
  BoundedMap.set(lru, "x", 10, 1.9);
  BoundedMap.set(lru, "y", 20, 1.9);
  assert.deepEqual(
    [...lru.keys()],
    ["y"],
    "fractional cap >= 1 must floor to integer bound",
  );

  // 3b. pluginSourceFilesDigest enforces its 128-entry LRU cap directly.
  const digestRoot = path.join(root, "plugin-digests");
  const clockRef = path.join(root, "plugin-clock");
  fs.mkdirSync(clockRef, { recursive: true });
  const past = new Date(Date.now() - 3_600_000);
  const pluginDirs: string[] = [];
  for (let i = 0; i < 130; i += 1) {
    const dir = path.join(digestRoot, `p-${i}`);
    fs.mkdirSync(dir, { recursive: true });
    const goMod = path.join(dir, "go.mod");
    fs.writeFileSync(goMod, `module example.com/p${i}\n\ngo 1.24\n`);
    fs.utimesSync(goMod, past, past);
    // Only the first two are edited; the others fill the map.
    if (i < 2) {
      const mainGo = path.join(dir, "main.go");
      fs.writeFileSync(mainGo, `package main\nconst id = ${i}\n`);
      fs.utimesSync(mainGo, past, past);
    }
    pluginDirs.push(dir);
  }
  nextFilesystemTick();
  const heldStats = new Map<string, fs.BigIntStats>();
  const digestFs: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    lstat: (location) =>
      heldStats.get(path.resolve(location)) ??
      DEFAULT_FILESYSTEM_OPERATIONS.lstat(location),
  };
  refreshFilesystemClockReference(clockRef, digestFs);
  const oldDigest0 = pluginSourceFilesDigest(pluginDirs[0]!, digestFs);
  const oldDigest1 = pluginSourceFilesDigest(pluginDirs[1]!, digestFs);
  for (let i = 2; i < pluginDirs.length; i += 1) {
    pluginSourceFilesDigest(pluginDirs[i]!, digestFs);
    if (i === 70) {
      // Touch p-1 mid-way so it stays newer than p-0 under LRU eviction.
      pluginSourceFilesDigest(pluginDirs[1]!, digestFs);
    }
  }
  // Hold metadata of p-0 and p-1 and mutate both files on disk.
  for (const idx of [0, 1]) {
    const dir = pluginDirs[idx]!;
    heldStats.set(path.resolve(dir), DEFAULT_FILESYSTEM_OPERATIONS.lstat(dir));
    for (const name of ["go.mod", "main.go"]) {
      const file = path.join(dir, name);
      heldStats.set(
        path.resolve(file),
        DEFAULT_FILESYSTEM_OPERATIONS.lstat(file),
      );
    }
    fs.appendFileSync(path.join(dir, "main.go"), "// mutated\n");
  }
  const freshDigest0 = pluginSourceDigest(pluginDirs[0]!);
  assert.notEqual(freshDigest0, oldDigest0);
  assert.equal(
    pluginSourceFilesDigest(pluginDirs[0]!, digestFs),
    freshDigest0,
    "oldest untouched plugin directory must have been evicted beyond the 128-entry LRU cap and re-read from disk",
  );
  assert.equal(
    pluginSourceFilesDigest(pluginDirs[1]!, digestFs),
    oldDigest1,
    "recently touched plugin directory must survive 128-entry LRU eviction and reuse its cached digest under held metadata",
  );

  // 4. matchesCachedExternalInputs short-circuits on the first mismatch without probing remaining inputs or recapturing metadata.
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
    let dep0Lstats = 0;
    const filesystem = transformFilesystem(
      createTtscTransformCache({
        readFile(file) {
          if (deps.includes(file)) touched.add(file);
          return fs.readFileSync(file);
        },
        lstat(file) {
          if (deps.includes(file)) touched.add(file);
          if (file === deps[0]) dep0Lstats += 1;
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
    assert.equal(
      dep0Lstats,
      1,
      "mismatched input must return before recapturing post-read metadata signature",
    );
  } finally {
    fixture.dispose();
  }
}
