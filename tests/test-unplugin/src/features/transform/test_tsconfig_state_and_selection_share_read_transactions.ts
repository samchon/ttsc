import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readTransformTsconfigState } from "../../../../../packages/unplugin/src/core/transform/tsconfig/readTransformTsconfigState";
import { TsconfigReadTransaction } from "../../../../../packages/unplugin/src/core/tsconfig/TsconfigReadTransaction";
import { readTsconfigReferences } from "../../../../../packages/unplugin/src/core/tsconfig/readTsconfigReferences";
import { readTsconfigSourceSnapshot } from "../../../../../packages/unplugin/src/core/tsconfig/readTsconfigSourceSnapshot";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies transform config-state assembly shares one read transaction across
 * all derived views and source snapshots.
 *
 * Materializing a transform wrapper needs membership policy, effective paths,
 * template compiler options, template file specs and raw source bytes. Reading
 * each view in an independent transaction repeated every disk read, JSONC parse
 * and extends resolution five times per snapshot and allowed different views to
 * observe different file states.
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
 *
 * @evidence contracts/testing.md#behavioral-verification Calls readTransformTsconfigState, readTsconfigReferences and readTsconfigSourceSnapshot on real temporary tsconfig files, asserting shared transaction loading counts, materialized values, signature changes and coupled error handling in readSource.
 * @evidence contracts/testing.md#independent-expectations Authored JSON fixtures and Node path anchors independently specify expected paths, templates, references and raw snapshot entries; a counting Map subclass passed to TsconfigReadTransaction observes exact load counts without patching fs.
 * @evidence contracts/testing.md#distinguishing-cases Shared single-transaction assembly contrasts with a fresh call after base-config mutation; a pre-populated stale configs entry contrasts with missing and unparseable disk reads.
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
    "packages/pkg-a/tsconfig.json": JSON.stringify({ include: ["src"] }),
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
  const ledger = new TestFailureLedger();
  for (const [name, config, stale] of [
    ["a missing config", missingConfig, { extends: "../base.json" }],
    ["a malformed config", malformedConfig, { extends: "./base.json" }],
  ] as const)
    ledger.row(name, () => {
      const coupled = new TsconfigReadTransaction(
        new Map<string, unknown>([[config, stale]]),
      );
      assert.deepEqual(
        coupled.readSource(config),
        { contents: null, parsed: null },
        "the text and the parsed value fall together",
      );
      assert.equal(coupled.read(config), null, "the stale value is gone");
      assert.deepEqual(
        readTsconfigSourceSnapshot(config, coupled),
        [{ path: config, contents: null }],
        "no snapshot follows the stale extends",
      );
    });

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
  ledger.throwIfFailed("a config that no longer reads");
}
