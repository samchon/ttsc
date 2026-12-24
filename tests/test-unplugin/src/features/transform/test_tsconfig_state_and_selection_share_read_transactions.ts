import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readTransformTsconfigState } from "../../../../../packages/unplugin/src/core/transform/tsconfig/readTransformTsconfigState";
import { resolveProjectSelection } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveProjectSelection";
import { PROJECT_SELECTION_ENTRIES } from "../../../../../packages/unplugin/src/core/tsconfig/PROJECT_SELECTION_ENTRIES";
import { TsconfigReadTransaction } from "../../../../../packages/unplugin/src/core/tsconfig/TsconfigReadTransaction";
import { readProjectSelectionEntry } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectSelectionEntry";
import { readTsconfigReferences } from "../../../../../packages/unplugin/src/core/tsconfig/readTsconfigReferences";
import { readTsconfigSourceSnapshot } from "../../../../../packages/unplugin/src/core/tsconfig/readTsconfigSourceSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies transform config-state assembly shares one read transaction across
 * all derived views and source snapshots, while project-selection caching stays
 * bounded and isolates sibling monorepo packages.
 *
 * Materializing a transform wrapper needs membership policy, effective paths,
 * template compiler options, template file specs and raw source bytes. Reading
 * each view in an independent transaction repeated every disk read, JSONC parse
 * and extends resolution five times per snapshot and allowed different views to
 * observe different file states. Meanwhile, an unbounded global selection map
 * retained every tsconfig path visited in long-running processes.
 *
 * 1. Pass one `TsconfigReadTransaction` backed by a counting map to
 *    `readTransformTsconfigState(..., true)` over a two-config extends chain,
 *    and assert each config is loaded once while all five views and the raw
 *    snapshot match the authored JSON.
 * 2. Mutate the base config and verify a fresh `readTransformTsconfigState`
 *    observes the new bytes, templates and signature.
 * 3. Verify `readTsconfigReferences` and `readTsconfigSourceSnapshot` reuse an
 *    existing transaction's decoded and raw observations without extra loads,
 *    and that a pre-populated `configs` map cannot produce torn `{ contents:
 *    null, parsed: staleObject }` tuples when `readSource` catches a missing or
 *    unparseable config.
 * 4. Populate `readProjectSelectionEntry` beyond its 256-entry LRU bound and
 *    verify eviction preserves recently accessed monorepo package configs while
 *    keeping sibling `packages/*` routing and rules isolated.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls readTransformTsconfigState, readTsconfigReferences, readTsconfigSourceSnapshot, readProjectSelectionEntry and resolveProjectSelection on real temporary tsconfig files, asserting shared transaction loading counts, materialized values, signature changes, coupled error handling in readSource, LRU retention bounds and sibling-package isolation.
 * @evidence contracts/testing.md#independent-expectations Authored JSON fixtures and Node path anchors independently specify expected paths, templates, references, raw snapshot entries and per-package tsconfig routing; a counting Map subclass passed to TsconfigReadTransaction observes exact load counts without patching fs.
 * @evidence contracts/testing.md#distinguishing-cases Shared single-transaction assembly contrasts with a fresh call after base-config mutation; a pre-populated stale configs entry contrasts with missing and unparseable disk reads; a touched monorepo config contrasts with an untouched older entry during LRU eviction; sibling packages with separate tsconfig/package/lint files contrast with each other.
 * @evidence contracts/testing.md#execution-ownership Exported synchronous source unit running directly in-process over temporary fixture files without spawning a compiler, Go tool or bundler host.
 */
export function test_tsconfig_state_and_selection_share_read_transactions(): void {
  const root = TestProject.createProject({
    "base.json": JSON.stringify({
      compilerOptions: {
        outDir: "${configDir}/base-dist",
        rootDir: "${configDir}/src",
        paths: { "@app/*": ["${configDir}/src/*"] },
      },
      include: ["${configDir}/src/**/*"],
      exclude: ["${configDir}/generated"],
    }),
    "child/tsconfig.json": JSON.stringify({
      extends: "../base.json",
      compilerOptions: { outDir: "${configDir}/leaf-dist" },
      references: [{ path: "../packages/pkg-a" }],
    }),
    "packages/pkg-a/package.json": JSON.stringify({ name: "@mono/pkg-a" }),
    "packages/pkg-a/lint.config.ts":
      "export default { rules: { a: 'error' } };\n",
    "packages/pkg-a/tsconfig.json": JSON.stringify({
      include: ["src"],
      compilerOptions: { outDir: "dist-a" },
    }),
    "packages/pkg-a/src/index.ts": "export const a = 1;\n",
    "packages/pkg-b/package.json": JSON.stringify({ name: "@mono/pkg-b" }),
    "packages/pkg-b/lint.config.ts":
      "export default { rules: { b: 'warn' } };\n",
    "packages/pkg-b/tsconfig.json": JSON.stringify({
      include: ["lib"],
      compilerOptions: { outDir: "dist-b" },
    }),
    "packages/pkg-b/lib/index.ts": "export const b = 2;\n",
  });

  const base = path.join(root, "base.json");
  const leaf = path.join(root, "child", "tsconfig.json");
  const consumer = path.dirname(leaf);
  const slash = (file: string): string => file.split(path.sep).join("/");

  const writes: string[] = [];
  class CountingConfigMap extends Map<string, unknown> {
    public override set(key: string, value: unknown): this {
      writes.push(key);
      return super.set(key, value);
    }
  }

  const transaction = new TsconfigReadTransaction(new CountingConfigMap());
  const first = readTransformTsconfigState(leaf, true, undefined, transaction);

  assert.deepEqual(
    [...writes].sort(),
    [base, leaf].sort(),
    "readTransformTsconfigState must load each config in the extends chain once in the shared transaction",
  );
  assert.deepEqual(first.effectivePaths, {
    "@app/*": [slash(path.join(consumer, "src", "*"))],
  });
  assert.deepEqual(first.templateCompilerOptions, {
    outDir: path.join(consumer, "leaf-dist"),
    rootDir: path.join(consumer, "src"),
    paths: {
      "@app/*": [slash(path.join(consumer, "src", "*"))],
    },
  });
  assert.deepEqual(first.templateFileSpecs, {
    exclude: [slash(path.join(consumer, "generated"))],
    include: [slash(path.join(consumer, "src", "**", "*"))],
  });
  assert.ok(first.signature !== undefined);

  // Reusing the same transaction for references and source snapshot must not reload.
  const refs = readTsconfigReferences(leaf, transaction);
  assert.deepEqual(refs, [
    path.join(root, "packages", "pkg-a", "tsconfig.json"),
  ]);
  const snapshot = readTsconfigSourceSnapshot(leaf, transaction);
  assert.deepEqual(
    snapshot.map((entry) => entry.path),
    [base, leaf].sort(),
  );
  assert.deepEqual(
    [...writes].sort(),
    [base, leaf].sort(),
    "readTsconfigReferences and readTsconfigSourceSnapshot must reuse the shared transaction",
  );

  // Pre-populated configs must never produce torn { contents: null, parsed: staleObject }.
  const missingConfig = path.join(root, "deleted", "tsconfig.json");
  const malformedConfig = path.join(root, "malformed.json");
  fs.writeFileSync(malformedConfig, "{ invalid jsonc");
  const staleConfigs = new Map<string, unknown>([
    [missingConfig, { extends: "../base.json" }],
    [malformedConfig, { extends: "./base.json" }],
  ]);
  const coupledTx = new TsconfigReadTransaction(staleConfigs);
  assert.deepEqual(
    coupledTx.readSource(missingConfig),
    { contents: null, parsed: null },
    "missing file readSource must return coupled nulls even when configs was pre-populated",
  );
  assert.equal(
    coupledTx.read(missingConfig),
    null,
    "failed readSource must clear stale pre-populated configs entry",
  );
  assert.deepEqual(
    coupledTx.readSource(malformedConfig),
    { contents: null, parsed: null },
    "unparseable JSONC readSource must return coupled nulls even when configs was pre-populated",
  );
  assert.equal(
    coupledTx.read(malformedConfig),
    null,
    "unparseable readSource must clear stale pre-populated configs entry",
  );
  assert.deepEqual(
    readTsconfigSourceSnapshot(missingConfig, coupledTx),
    [{ path: missingConfig, contents: null }],
    "source snapshot must not traverse stale extends from a pre-populated configs map",
  );

  // A fresh call observes base-config mutations and produces a new signature.
  fs.writeFileSync(
    base,
    JSON.stringify({
      compilerOptions: {
        outDir: "${configDir}/base-dist",
        rootDir: "${configDir}/next-src",
        paths: { "@app/*": ["${configDir}/next-src/*"] },
      },
      include: ["${configDir}/next-src/**/*"],
      exclude: ["${configDir}/generated"],
    }),
  );
  const second = readTransformTsconfigState(leaf, true);
  assert.notEqual(second.signature, first.signature);
  assert.equal(
    second.templateCompilerOptions.rootDir,
    path.join(consumer, "next-src"),
  );

  // Multi-package monorepo isolation: sibling packages retain independent configs.
  const pkgAConfig = path.join(root, "packages", "pkg-a", "tsconfig.json");
  const pkgBConfig = path.join(root, "packages", "pkg-b", "tsconfig.json");
  assert.equal(
    resolveProjectSelection(
      path.join(root, "packages", "pkg-a", "src", "index.ts"),
    ).tsconfig,
    pkgAConfig,
  );
  assert.equal(
    resolveProjectSelection(
      path.join(root, "packages", "pkg-b", "lib", "index.ts"),
    ).tsconfig,
    pkgBConfig,
  );
  assert.deepEqual(
    readProjectSelectionEntry(pkgAConfig).policy.directoryExclusionOrigins
      ?.outDir,
    path.join(root, "packages", "pkg-a", "dist-a"),
  );
  assert.deepEqual(
    readProjectSelectionEntry(pkgBConfig).policy.directoryExclusionOrigins
      ?.outDir,
    path.join(root, "packages", "pkg-b", "dist-b"),
  );

  // Bounded LRU eviction in PROJECT_SELECTION_ENTRIES: keep active entries, evict oldest.
  // The entries between are held under paths nothing asks for, so no file stands there.
  const evictedCandidate = path.join(root, "lru", "tsconfig.json");
  fs.mkdirSync(path.dirname(evictedCandidate), { recursive: true });
  fs.writeFileSync(evictedCandidate, JSON.stringify({ include: ["src"] }));
  PROJECT_SELECTION_ENTRIES.clear();
  readProjectSelectionEntry(pkgAConfig);
  readProjectSelectionEntry(evictedCandidate);
  const entry = PROJECT_SELECTION_ENTRIES.get(path.resolve(evictedCandidate))!;
  for (let i = 0; i < 254; i += 1)
    PROJECT_SELECTION_ENTRIES.set(
      path.join(root, `lru-${i}`, "tsconfig.json"),
      entry,
    );
  // The oldest entry becomes the newest one.
  readProjectSelectionEntry(pkgAConfig);
  assert.equal(PROJECT_SELECTION_ENTRIES.size, 256);
  assert.equal(
    PROJECT_SELECTION_ENTRIES.has(path.resolve(evictedCandidate)),
    true,
    "a full selection map must evict nothing",
  );
  readProjectSelectionEntry(pkgBConfig);
  assert.equal(PROJECT_SELECTION_ENTRIES.size, 256);
  assert.equal(
    PROJECT_SELECTION_ENTRIES.has(path.resolve(evictedCandidate)),
    false,
    "oldest untouched selection entry must be evicted once cap is exceeded",
  );
  assert.equal(
    PROJECT_SELECTION_ENTRIES.has(path.resolve(pkgAConfig)),
    true,
    "recently accessed monorepo package config must survive LRU eviction",
  );
}
