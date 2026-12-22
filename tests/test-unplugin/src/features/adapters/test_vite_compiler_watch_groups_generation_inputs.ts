import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import type { TtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/TtscTransformCache";
import { evictGeneration } from "../../../../../packages/unplugin/src/core/transform/cache/evictGeneration";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { createViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/createViteServeInputWatch";
import { createViteServeWatchHooks } from "../../../../../packages/unplugin/src/core/vite/createViteServeWatchHooks";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";
import { collectGarbage } from "../../internal/collectGarbage";

/**
 * Verifies Vite shares compiler input registration without widening module
 * invalidation.
 *
 * Two delivered modules share one declaration. Only one depends on a private
 * input.
 *
 * 1. Deliver both modules through the actual Vite hook and capture the input
 *    handoffs.
 * 2. Change the private input and require only its dependent module to reload.
 * 3. Release that module, then change the shared declaration and require the other
 *    module to reload.
 * 4. Evict several compiler generations and verify their outputs can be collected
 *    while the oldest importer's resolver watch works.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual delivery, Vite registration and native file comparisons use fixture files and an injected notification. Explicit collections check eight retired generations before the oldest importer's reload.
 * @evidence contracts/testing.md#independent-expectations Explicit graph edges identify the single private dependent, and both modules consume the authored declaration.
 * @evidence contracts/testing.md#distinguishing-cases One shared array contrasts with per-module registration. Private, shared and retired-generation resolver inputs exercise selective fanout through replacements and removal of one importer.
 * @evidence contracts/testing.md#execution-ownership Uses the observer's watch seam and closes both watchers. The runner owns each temporary root, and no other process starts.
 */
export async function test_vite_compiler_watch_groups_generation_inputs(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-vite-watch-group-"),
  );
  const config = path.join(root, "tsconfig.json");
  const first = path.join(root, "first.ts");
  const second = path.join(root, "second.ts");
  const shared = path.join(root, "shared.d.ts");
  const privateInput = path.join(root, "private.d.ts");
  for (const file of [first, second, shared, privateInput])
    fs.writeFileSync(file, "export {};\n");
  fs.writeFileSync(config, '{"include":["*.ts"]}');
  const cached: TtscCachedProjectTransform = {
    inputHashes: {},
    membershipPolicy: readProjectMembershipPolicy(config),
    projectRoot: root,
    scratchDirectory: path.join(root, "already-disposed-compiler-scratch"),
    tsconfig: config,
    result: {
      type: "success",
      typescript: { "first.ts": "export {};", "second.ts": "export {};" },
      graph: {
        edges: { "first.ts": ["private.d.ts"], "second.ts": [] },
        globals: ["shared.d.ts"],
        configs: ["tsconfig.json"],
      },
    },
  };
  let signal: ((event: string, file: string | null) => void) | undefined;
  const watch = createViteServeInputWatch({
    watch(_root, listener) {
      signal = listener;
      return { close() {} };
    },
    poll: () => ({ close() {} }),
  });
  const observations: unknown[] = [];
  const invalidated = new Set<string>();
  watch.attach({
    config: { root },
    moduleGraph: {
      getModulesByFile: (file) => new Set([{ file }]),
      invalidateModule: (node) =>
        invalidated.add(path.resolve((node as { file: string }).file)),
    },
  });
  const deliver = (file: string) => {
    const hooks = createViteServeWatchHooks(
      "serve",
      true,
      {
        replace: () =>
          assert.fail("the module must join generation observation"),
        replaceGeneration(importer, startedAt, owner, inputs, local, affected) {
          observations.push(inputs);
          assert.ok(inputs.some((input) => input.file === shared));
          assert.ok(!local.some((input) => input.file === shared));
          return watch.replaceGeneration!(
            importer,
            startedAt,
            owner,
            inputs,
            local,
            affected,
          );
        },
      },
      file,
      watch.begin(),
    );
    notifyWatchInputs(hooks, cached, file, {
      consulted: [config],
      filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
      tsconfig: config,
    });
  };
  const change = async (file: string, importer: string) => {
    fs.writeFileSync(file, "export const moved: number;\n");
    assert.ok(signal);
    signal("change", path.relative(root, file));
    await waitFor(
      () => invalidated.has(importer),
      "the changed input's importer",
    );
    assert.deepEqual([...invalidated], [importer]);
    invalidated.clear();
  };
  try {
    deliver(first);
    deliver(second);
    assert.equal(observations.length, 2);
    assert.equal(observations[0], observations[1]);
    await change(privateInput, first);
    watch.forget(first);
    await change(shared, second);
  } finally {
    await watch.dispose();
  }
  await assertRetiredGenerationsAreCollected();
}

/**
 * Deliver one module from each of eight generations and evict each generation.
 * Require every result to be collected while the watch still holds the modules'
 * inputs, then change the oldest module's candidate and require its reload.
 */
async function assertRetiredGenerationsAreCollected(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-vite-retired-results-"),
  );
  const config = path.join(root, "tsconfig.json");
  fs.writeFileSync(config, '{"include":["*.ts"]}');
  const policy = readProjectMembershipPolicy(config);
  let signal: ((event: string, file: string | null) => void) | undefined;
  const watch = createViteServeInputWatch({
    watch(_root, listener) {
      signal = listener;
      return { close() {} };
    },
    poll: () => ({ close() {} }),
  });
  const invalidated = new Set<string>();
  watch.attach({
    config: { root },
    moduleGraph: {
      getModulesByFile: (file) => new Set([{ file }]),
      invalidateModule: (node) =>
        invalidated.add(path.resolve((node as { file: string }).file)),
    },
  });
  const cache: TtscTransformCache = new Map();
  // A frame of its own, so no local of the caller holds a generation.
  const deliverAndEvict = (index: number) => {
    const key = `module-${index}.ts`;
    const choice = `candidate-${index}.d.ts`;
    const importer = path.join(root, key);
    const dependency = path.join(root, choice);
    fs.writeFileSync(importer, "export {};\n");
    fs.writeFileSync(dependency, "export {};\n");
    const result = {
      type: "success" as const,
      typescript: { [key]: `export const generation = ${index};` },
      graph: {
        edges: { [key]: [] },
        globals: [],
        configs: ["tsconfig.json"],
        candidates: { [key]: [choice] },
      },
      dependenciesComplete: [key],
    };
    const cached: TtscCachedProjectTransform = {
      inputHashes: {},
      membershipPolicy: policy,
      projectRoot: root,
      result,
      scratchDirectory: path.join(root, `disposed-${index}`),
      tsconfig: config,
    };
    const pending = Promise.resolve(cached);
    cache.set(config, pending);
    notifyWatchInputs(
      createViteServeWatchHooks("serve", true, watch, importer, watch.begin()),
      cached,
      importer,
      {
        consulted: [config],
        filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
        tsconfig: config,
      },
    );
    const state = envelopeDerivation(cached);
    assert.ok(state.graph);
    evictGeneration(cache, config, pending);
    return {
      dependency,
      importer,
      references: [
        new WeakRef<object>(cached),
        new WeakRef<object>(result),
        new WeakRef<object>(state.graph.inputObservations),
      ],
    };
  };
  try {
    const deliveries = Array.from({ length: 8 }, (_, index) =>
      deliverAndEvict(index),
    );
    assert.equal(cache.size, 0);
    const references = deliveries.flatMap((delivery) => delivery.references);
    assert.ok(
      await collectGarbage(() =>
        references.every((reference) => reference.deref() === undefined),
      ),
      "the watch retained a retired generation",
    );
    const first = deliveries[0]!;
    fs.writeFileSync(first.dependency, "export const changed: number;\n");
    assert.ok(signal);
    signal("change", path.relative(root, first.dependency));
    await waitFor(
      () => invalidated.has(first.importer),
      "the retired generation's resolver input",
    );
    assert.deepEqual([...invalidated], [first.importer]);
  } finally {
    await watch.dispose();
  }
}
