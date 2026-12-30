import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import type { TtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/TtscTransformCache";
import { evictGeneration } from "../../../../../packages/unplugin/src/core/transform/cache/evictGeneration";
import { derivationIdentity } from "../../../../../packages/unplugin/src/core/transform/envelope/derivationIdentity";
import { deriveWatchInputsFromIndexes } from "../../../../../packages/unplugin/src/core/transform/envelope/deriveWatchInputsFromIndexes";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { envelopeGraphIndexes } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeGraphIndexes";
import { selectAffectedFiles } from "../../../../../packages/unplugin/src/core/transform/envelope/selectAffectedFiles";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { hostInputStateHash } from "../../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { createViteServeInputWatch } from "../../../../../packages/unplugin/src/core/vite/createViteServeInputWatch";
import { createViteServeWatchHooks } from "../../../../../packages/unplugin/src/core/vite/createViteServeWatchHooks";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { referencePath } from "../../../../utils/src/internal/referencePath";
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";

/**
 * Verifies Vite shares compiler input registration without widening module
 * invalidation.
 *
 * Two delivered modules share one declaration. Only one depends on a private
 * input.
 *
 * 1. Deliver both modules through the actual Vite hook and capture the input
 *    handoffs. Ask both importers about one change and count its passes.
 * 2. Change the private input and require only its dependent module to reload.
 *    Release that module, then change the shared declaration and require the
 *    other module to reload.
 * 3. Evict several compiler generations and verify that nothing holds their
 *    outputs while the oldest importer's resolver watch works. Then compare the
 *    change routing of one graph with each file's watch list, and count its
 *    edge reads over a module chain.
 * 4. Edit modules one after another and count the generations still asked about a
 *    change of their common input.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual delivery, Vite registration and native file comparisons use fixture files and an injected notification. The references of the live watch are followed for eight retired generations before the oldest importer's reload.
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
    authority: GenerationAuthority.INCOMPLETE,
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
  const matchers: ((changed: ReadonlySet<string>) => boolean)[] = [];
  const projects = new Set<string>();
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
        replaceGeneration(...registration) {
          const [importer, , , project, inputs, local, affected] = registration;
          observations.push(inputs);
          projects.add(project);
          matchers.push((changed) => affected(importer, changed));
          assert.ok(inputs.some((input) => input.file === shared));
          assert.ok(!local.some((input) => input.file === shared));
          return watch.replaceGeneration!(...registration);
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
    assert.deepEqual([...projects], [config]);
    // The host asks every importer about one set, which one pass answers.
    let passes = 0;
    const moved = new Set([privateInput]);
    moved[Symbol.iterator] = () => {
      ++passes;
      return moved.values();
    };
    assert.deepEqual(
      matchers.map((affected) => affected(moved)),
      [true, false],
    );
    assert.equal(passes, 1, "all importers share one pass over the change");
    await change(privateInput, first);
    watch.forget(first);
    await change(shared, second);
  } finally {
    await watch.dispose();
  }
  await assertRetiredGenerationsAreCollected();
  await assertLaterGenerationsTakeOver();
  assertAffectedFilesMatchTheirWatchLists(root);
}

/**
 * Edit one module after another and deliver only the edited one, as Vite does.
 * Require the last generation alone to answer for a common input, whoever
 * delivered its importers. A module whose input changed unheard keeps its own
 * generation until the change is heard, and another project keeps its own.
 */
async function assertLaterGenerationsTakeOver(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-vite-taken-over-"),
  );
  const at = (name: string) => path.join(root, name);
  const modules = ["m0.ts", "m1.ts", "m2.ts", "m3.ts"];
  const write = (name: string, text: string) =>
    fs.writeFileSync(at(name), `export type T = "${text}";\n`);
  const names = [
    ...modules,
    "index.ts",
    "late.ts",
    "ambient.d.ts",
    "late.d.ts",
    "shared.d.ts",
  ];
  for (const name of names) write(name, "first");
  for (const config of ["tsconfig.json", "other.json"])
    fs.writeFileSync(at(config), '{"include":["*.ts"]}');
  let signal: ((event: string, file: string | null) => void) | undefined;
  const watch = createViteServeInputWatch({
    watch(_root, listener) {
      signal = listener;
      return { close() {} };
    },
    poll: () => ({ close() {} }),
  });
  const invalidated: string[] = [];
  watch.attach({
    config: { root },
    moduleGraph: {
      getModulesByFile: (file) => new Set([{ file }]),
      invalidateModule: (node) =>
        void invalidated.push(path.basename((node as { file: string }).file)),
    },
  });
  /** Which generations were asked about a change, by their labels. */
  const asked = new Set<string>();
  const generate = (label: string, config: string) => {
    const cached: TtscCachedProjectTransform = {
      authority: GenerationAuthority.INCOMPLETE,
      inputHashes: Object.fromEntries(
        [...names, config].map((name) => [name, hostInputStateHash(at(name))!]),
      ),
      membershipPolicy: readProjectMembershipPolicy(at(config)),
      projectRoot: root,
      scratchDirectory: at(`disposed-${label}`),
      tsconfig: at(config),
      result: {
        type: "success",
        typescript: {},
        graph: {
          edges: {
            ...Object.fromEntries(
              modules.map((name) => [name, ["shared.d.ts"]]),
            ),
            "index.ts": modules,
            "late.ts": ["late.d.ts", "shared.d.ts"],
          },
          // Only the other project declares this one.
          globals: config === "other.json" ? ["ambient.d.ts"] : [],
          configs: [config],
        },
      },
    };
    return (...files: string[]) => {
      for (const file of files)
        notifyWatchInputs(
          createViteServeWatchHooks(
            "serve",
            true,
            {
              replace: () => assert.fail("every module joins its generation"),
              replaceGeneration: (importer, startedAt, ...registration) => {
                const [owner, project, inputs, local, affected] = registration;
                return watch.replaceGeneration!(
                  importer,
                  startedAt,
                  owner,
                  project,
                  inputs,
                  local,
                  (file, changed) => {
                    asked.add(label);
                    return affected(file, changed);
                  },
                );
              },
            },
            at(file),
            watch.begin(),
          ),
          cached,
          at(file),
          {
            consulted: [at(config)],
            filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
            tsconfig: at(config),
          },
        );
    };
  };
  /** Report a change and require exactly these modules to be reloaded. */
  const hear = async (name: string, ...expected: string[]) => {
    asked.clear();
    signal!("change", name);
    await waitFor(() => invalidated.length !== 0, `the reload for ${name}`);
    assert.deepEqual(new Set(invalidated.splice(0)), new Set(expected), name);
  };
  try {
    generate("other", "other.json")("m0.ts");
    // The other project holds `m0.ts` alone, so this one never delivers it.
    generate("0", "tsconfig.json")("m1.ts", "m2.ts", "m3.ts", "index.ts");
    generate("0b", "tsconfig.json")("late.ts");
    for (const [index, name] of ["m1.ts", "m2.ts", "m3.ts"].entries()) {
      write(name, "second");
      // The index is reported at the first edit and never requested again.
      await hear(name, "index.ts");
      generate(String(index + 1), "tsconfig.json")(name);
    }
    // `late.d.ts` changes unheard, and the next generation compiles it.
    write("late.d.ts", "second");
    write("m1.ts", "third");
    generate("4", "tsconfig.json")("m1.ts");
    await hear("late.d.ts", "late.ts");
    assert.ok(asked.has("3"), "the unheard change keeps its generation");
    write("m2.ts", "third");
    generate("5", "tsconfig.json")("m2.ts");
    write("shared.d.ts", "second");
    await hear("shared.d.ts", ...modules, "index.ts", "late.ts");
    assert.deepEqual([...asked].sort(), ["5", "other"]);
    // The other project's module was reported and not delivered since. It still
    // depends on an input that the next generation here never read.
    write("m3.ts", "third");
    generate("6", "tsconfig.json")("m3.ts");
    write("ambient.d.ts", "second");
    await hear("ambient.d.ts", "m0.ts");
  } finally {
    await watch.dispose();
  }
}

/**
 * For every file and every change of one authored graph, require the answer of
 * the file's own derived watch list. Then require one change to read each edge
 * list of a module chain at most once for all of its modules.
 */
function assertAffectedFilesMatchTheirWatchLists(root: string): void {
  const scratch = path.join(root, "scratch");
  const options = {
    projectRoot: root,
    scratchDirectory: scratch,
    temporaryTsconfig: path.join(root, "generated.json"),
  };
  const prepare = (
    result: Extract<TtscCachedProjectTransform["result"], { type: "success" }>,
  ) => {
    const props = { projectRoot: root, result };
    const state = envelopeDerivation(props);
    const graph = { ...envelopeGraphIndexes(state, props) };
    const lists = (file: string) =>
      deriveWatchInputsFromIndexes(
        state,
        graph,
        { ...options, file },
        result,
        [path.join(root, "plugin.go")],
        derivationIdentity(state, file),
      );
    const select = (changed: ReadonlySet<string>) =>
      selectAffectedFiles(
        state,
        graph,
        options,
        result,
        [path.join(root, "plugin.go")],
        changed,
      );
    return { graph, lists, select };
  };

  const authored = prepare({
    type: "success",
    typescript: {},
    graph: {
      edges: {
        // A cycle, and three files entering it under different declarations.
        "a.ts": ["b.ts"],
        "b.ts": ["c.ts", "scratch/copy.ts"],
        "c.ts": ["a.ts", "leaf.d.ts"],
        "complete.ts": ["b.ts"],
        "volatile.ts": ["b.ts"],
        "alone.ts": [],
      },
      globals: ["global.d.ts"],
      configs: ["tsconfig.json", "generated.json"],
      resolutionInputs: ["package.json"],
      candidates: { "c.ts": ["leaf.ts"], "alone.ts": ["missing.ts"] },
    },
    dependencies: {
      "alone.ts": ["schema.json"],
      "complete.ts": ["schema.json", "a.ts", "complete.ts"],
      [path.join(root, "a.ts")]: ["a.json"],
    },
    dependenciesComplete: ["complete.ts", "volatile.ts"],
    volatile: ["volatile.ts"],
    hostInputs: ["host.cjs"],
  });
  const files = [
    "a.ts",
    "b.ts",
    "c.ts",
    "complete.ts",
    "volatile.ts",
    "alone.ts",
    "outside.ts",
  ].map((name) => path.join(root, name));
  const inputs = [
    ...new Set([
      ...files,
      ...files.flatMap(authored.lists),
      path.join(scratch, "copy.ts"),
      options.temporaryTsconfig,
      path.join(root, "unrelated.ts"),
    ]),
  ];
  const changes = inputs.flatMap((left) =>
    inputs.map((right) => new Set([left, right])),
  );
  const answers = new Set<string>();
  const lists = new Map(
    files.map((file) => [
      file,
      authored.lists(file).map((input) => path.resolve(input)),
    ]),
  );
  const ledger = new TestFailureLedger();
  for (const changed of changes) {
    const label = `the change of ${[...changed].join(" and ")}`;
    ledger.row(label, () => {
      const affected = authored.select(changed);
      const selected = files.filter(affected);
      assert.deepEqual(
        selected,
        files.filter((file) =>
          lists.get(file)!.some((input) => changed.has(input)),
        ),
        label,
      );
      answers.add(selected.map((file) => path.basename(file)).join());
    });
  }
  // A host may ask through a linked directory. The changed file reaches itself
  // through its cycle, and its own change is still no input of it.
  const alias = path.join(root, "alias");
  fs.symlinkSync(
    root,
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  const affectedByA = authored.select(new Set([path.join(root, "a.ts")]));
  assert.deepEqual(
    ["a.ts", "b.ts", "alone.ts"].map((name) =>
      [root, alias].map((directory) => affectedByA(path.join(directory, name))),
    ),
    [
      [false, false],
      [true, true],
      [false, false],
    ],
  );
  // The graph separates the conditions, so equal answers are not all alike.
  for (const answer of [
    "",
    "a.ts",
    "a.ts,b.ts,c.ts,volatile.ts",
    "a.ts,b.ts,c.ts,complete.ts,volatile.ts",
    "a.ts,b.ts,c.ts,volatile.ts,alone.ts,outside.ts",
    "complete.ts,alone.ts",
    "a.ts,b.ts,c.ts,complete.ts,volatile.ts,alone.ts,outside.ts",
  ]) {
    ledger.row(`answer [${answer}]`, () => {
      assert.ok(answers.has(answer), `some change selects [${answer}]`);
    });
  }
  ledger.throwIfFailed("affected file watch list comparison rows failed");

  const names = Array.from({ length: 60 }, (_, index) => `chain-${index}.ts`);
  const chain = prepare({
    type: "success",
    typescript: {},
    graph: {
      edges: Object.fromEntries(
        names.map((name, index) => [name, names.slice(index + 1, index + 2)]),
      ),
      globals: [],
      configs: [],
    },
  });
  let reads = 0;
  chain.graph.edges = new Map(
    [...chain.graph.edges].map(([source, targets]) => [
      source,
      new Proxy(targets, {
        get: (target, property) => {
          if (property === Symbol.iterator) reads += 1;
          return Reflect.get(target, property);
        },
      }),
    ]),
  );
  const chained = names.map((name) => path.join(root, name));
  const affected = chain.select(new Set([path.join(root, "chain-59.ts")]));
  assert.deepEqual(chained.filter(affected), chained.slice(0, -1));
  // The last module is itself changed, so its own empty list is read again.
  assert.ok(reads <= names.length + 2, `${reads} edge lists read`);
}

/**
 * Deliver one module from each of eight generations and evict each generation.
 * Require that the watch, which still holds the modules' inputs, reaches none
 * of their results, then change the oldest module's candidate and require its
 * reload.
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
      authority: GenerationAuthority.INCOMPLETE,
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
      retired: [cached, result, state.graph.inputObservations] as object[],
    };
  };
  try {
    const deliveries = Array.from({ length: 8 }, (_, index) =>
      deliverAndEvict(index),
    );
    assert.equal(cache.size, 0);
    // No function captures the generations, or the case itself would hold them.
    const retired = deliveries.flatMap((delivery) => delivery.retired);
    // The functions stand for the state of the modules that delivered them.
    const owners = [
      watch,
      cache,
      signal!,
      createViteServeWatchHooks,
      envelopeDerivation,
      evictGeneration,
      notifyWatchInputs,
    ];
    assert.equal(
      referencePath(owners, retired),
      undefined,
      "the watch retained a retired generation",
    );
    assert.ok(
      referencePath([...owners, { cached: retired[0] }], retired),
      "a retained generation was not found",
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
