import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { SidecarEnvironment } from "../../../../../packages/ttsc/src/compiler/internal/sharedHost/SidecarEnvironment";
import { PluginDescriptorEvaluationCache } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorEvaluationCache";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the entry of a descriptor evaluation names everything the evaluation
 * was given, and only that.
 *
 * A factory may derive its source from `process.cwd()` or a variable without
 * reading a file, so no recorded input tells two such evaluations apart. Only
 * the entry's name does.
 *
 * 1. Locate one evaluation twice, and once more under values that select nothing.
 * 2. Change each authority alone; every one names an entry of its own.
 * 3. Withdraw the authorities that must exist; none leaves an entry.
 *
 * @evidence contracts/testing.md#behavioral-verification The production locator names entries for real files, folders and environments.
 * @evidence contracts/testing.md#independent-expectations Each row states whether an evaluation can observe the changed value.
 * @evidence contracts/testing.md#distinguishing-cases Working directory, context, request, version, variables, both runtimes by path and by bytes, an explicit and a declared store, per-run channels, undefined variables, a missing and a foreign runtime, an untrusted option, an unexplained startup module and a store that cannot be selected.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder; it starts nothing.
 */
export function test_descriptor_evaluation_cache_names_every_authority(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-descriptor-authority-"),
  );
  TestProject.writeFiles(root, {
    "project/package.json": '{"private":true}',
    "descriptor.cjs": "",
    "runtime-a": "authored a",
    "runtime-b": "authored b",
  });
  const file = (name: string): string => path.join(root, name);
  const env = SidecarEnvironment.merge(process.env, {
    NODE_OPTIONS: undefined,
    TTSC_CACHE_DIR: undefined,
    TTSC_CACHE_TRUSTED_PRELOADS: undefined,
  });
  const locate = (
    changes: Partial<
      Parameters<typeof PluginDescriptorEvaluationCache.locate>[0]
    > = {},
  ): string | null =>
    PluginDescriptorEvaluationCache.locate({
      cacheDir: file("cache"),
      context: { plugin: { transform: "./descriptor.cjs" } },
      cwd: root,
      projectRoot: file("project"),
      request: file("descriptor.cjs"),
      runtime: file("runtime-a"),
      version: "1.0.0",
      ...changes,
      env: SidecarEnvironment.merge(env, changes.env),
    });
  const original = locate();
  assert.ok(original);
  assert.equal(path.dirname(original), file(path.join("cache", "descriptors")));

  const ledger = new TestFailureLedger();
  for (const [name, changes] of [
    ["the same evaluation", {}],
    ["an empty startup graph", { expectedPreloadGraph: [] }],
    ["blank options", { env: { NODE_OPTIONS: " " } }],
    ["a run channel", { env: { TTSX_RUNTIME_MANIFEST: "run" } }],
    ["a report switch", { env: { TTSC_EXPLAIN_CACHE: "1" } }],
    ["a trace", { env: { TTSC_E2E_TRACE: file("trace") } }],
  ] as const)
    ledger.row(name, () => {
      const located = locate(changes);
      // Blank options are part of the environment the evaluator receives.
      if (name === "blank options") assert.ok(located);
      else assert.equal(located, original);
    });

  const names = new Map<string, string>([[original, "the original"]]);
  for (const [name, changes] of [
    ["cwd", { cwd: file("project") }],
    ["context", { context: { plugin: { transform: "./other.cjs" } } }],
    ["request", { request: file("other.cjs") }],
    ["version", { version: "1.0.1" }],
    ["variable", { env: { TTSC_UNIT_VALUE: "1" } }],
    ["another value", { env: { TTSC_UNIT_VALUE: "2" } }],
    ["options", { env: { NODE_OPTIONS: "--no-warnings" } }],
    ["runtime", { runtime: file("runtime-b") }],
    ["second runtime", { additionalRuntime: file("runtime-b") }],
    ["store", { cacheDir: file("second") }],
    [
      "declared store",
      { cacheDir: undefined, env: { TTSC_CACHE_DIR: file("third") } },
    ],
    ["default store", { cacheDir: undefined }],
  ] as const)
    ledger.row(name, () => {
      const located = locate(changes);
      assert.ok(located);
      assert.equal(names.get(located), undefined, "it needs its own entry");
      names.set(located, name);
      assert.equal(locate(changes), located, "it must be stable");
    });
  assert.notEqual(
    locate({ additionalRuntime: file("runtime-a") }),
    locate({ additionalRuntime: file("runtime-b") }),
  );

  fs.writeFileSync(file("runtime-a"), "authored A");
  const replaced = locate();
  assert.ok(replaced);
  assert.equal(names.has(replaced), false, "a replaced runtime");

  for (const [name, changes] of [
    ["a missing runtime", { runtime: file("absent") }],
    ["a runtime that is a folder", { runtime: file("project") }],
    ["a relative runtime", { runtime: "runtime-a" }],
    ["a missing second runtime", { additionalRuntime: file("absent") }],
    ["an untrusted option", { env: { NODE_OPTIONS: "--conditions=x" } }],
    [
      "an unexplained startup module",
      { expectedPreloadGraph: [file("descriptor.cjs")] },
    ],
    [
      "a store nobody could select",
      {
        cache: {
          select: () => {
            throw new Error("no store");
          },
        },
      },
    ],
  ] as const)
    ledger.row(name, () => assert.equal(locate(changes), null));
  ledger.throwIfFailed("Evaluations were named wrongly");
}
