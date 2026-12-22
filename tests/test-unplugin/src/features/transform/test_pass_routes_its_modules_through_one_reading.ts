import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import type { TtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/TtscTransformCache";
import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { createTransformCacheKey } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheKey";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { transformTtsc } from "../../../../../packages/unplugin/src/core/transform/transformTtsc";
import { TtscProjectRouting } from "../../../../../packages/unplugin/src/core/transform/tsconfig/TtscProjectRouting";
import { resolveProjectSelection } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveProjectSelection";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { notifyProjectRecord } from "../../../../../packages/unplugin/src/core/transform/watch/notifyProjectRecord";
import { prepareProjectRecordDirectories } from "../../../../../packages/unplugin/src/core/transform/watch/prepareProjectRecordDirectories";
import { isFile } from "../../../../../packages/unplugin/src/core/tsconfig/isFile";
import { readProjectSelectionEntry } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectSelectionEntry";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

const digest = (text: string): string =>
  createHash("sha256").update(text).digest("hex");

/**
 * Verifies a pass routes its modules through one reading, and its record
 * follows the state each pass observed.
 *
 * Every module read the config chain, every ancestor and the record storage
 * again although nothing changed (samchon/ttsc#2428). A reused generation kept
 * the old state of an edited solution config, so each later event rebuilt the
 * project (samchon/ttsc#2430).
 *
 * 1. Count every routing question of a solution project across a pass, a repeated
 *    delivery, preparation, a new pass, a reset and a host without passes.
 * 2. Deliver modules through the coordinator and count what the second one asks,
 *    then edit the config during a compile and require the older state.
 * 3. Prepare record storage once per pass, and again after a failure.
 * 4. Hand one generation over in successive passes with an edited, an unconsulted
 *    and an unchanged routing config. Then hand over the next generations:
 *    assert that they take over the configs that still hold, and no others.
 *
 * @evidence contracts/testing.md#behavioral-verification The real routing owner, coordinator, storage preparation and record writer run over temporary files while the supplied filesystem and readers count each question.
 * @evidence contracts/testing.md#independent-expectations Zero and positive counts, authored config names and SHA-256 of the authored bytes are literal; no production selection supplies an expected value.
 * @evidence contracts/testing.md#distinguishing-cases Shared first deliveries contrast with repeats, another epoch, a restarted epoch and no epoch; the same observation contrasts inside one pass, across passes and without passes.
 * @evidence contracts/testing.md#execution-ownership Everything runs in process on handwritten generations. No compiler, watcher or host starts, and every cache is reset.
 */
export async function test_pass_routes_its_modules_through_one_reading(): Promise<void> {
  const ledger = new TestFailureLedger();
  ledger.row("one reading per pass", sharesOneReadingPerPass);
  await ledger.rowAsync("a second delivery", deliversWithoutAskingAgain);
  ledger.row("storage once per pass", preparesStorageOncePerPass);
  for (const passes of [true, false])
    ledger.row(`the state of each pass, passes ${passes}`, () =>
      recordsTheStateEachPassObserved(passes),
    );
  ledger.throwIfFailed("a pass read or recorded wrongly");
}

function sharesOneReadingPerPass(): void {
  const solution =
    '{"files":[],"references":[{"path":"./tsconfig.app.json"}]}\n';
  const root = TestProject.createProject({
    "tsconfig.json": solution,
    // Only an excluded folder makes every file ask for the case rule.
    "tsconfig.app.json": '{"include":["src"],"exclude":["src/skipped"]}\n',
    "src/a.ts": "",
    "src/b.ts": "",
    "src/deep/c.ts": "",
    // A name of its own answers the directory's case policy without a process.
    "src/kept.txt": "",
    "src/deep/kept.txt": "",
  });
  const at = (...names: string[]) => path.join(root, ...names);
  const asked: string[] = [];
  const cache = createTtscTransformCache({
    stat: (file) => {
      asked.push(`stat ${path.relative(root, file)}`);
      return fs.statSync(file);
    },
    readFile: (file) => {
      asked.push(`read ${path.relative(root, file)}`);
      return fs.readFileSync(file);
    },
  });
  const filesystem = transformFilesystem(cache);
  const route = (routing: TtscProjectRouting, file: string) => {
    asked.length = 0;
    const selection = resolveProjectSelection(
      file,
      undefined,
      filesystem,
      routing,
    );
    assert.equal(selection.tsconfig, at("tsconfig.app.json"));
    const inputs = routing.observe([
      ...selection.consulted,
      selection.tsconfig,
    ]);
    return { asked: [...asked].sort(), inputs };
  };
  const deliver = (file: string, delivering = true) =>
    route(TtscProjectRouting.open(cache, filesystem, file, delivering), file);

  // The first module asks each question once. An absent candidate is classified
  // after its failed read.
  const whole = [
    `read ${path.join("src", "tsconfig.json")}`,
    "read tsconfig.app.json",
    "read tsconfig.json",
    `stat ${path.join("src", "tsconfig.json")}`,
    `stat ${path.join("src", "tsconfig.json")}`,
    "stat tsconfig.json",
  ];
  try {
    // Without passes every delivery asks.
    assert.deepEqual(deliver(at("src", "a.ts")).asked, whole);
    assert.deepEqual(deliver(at("src", "b.ts")).asked, whole);

    beginTtscTransformBuild(cache);
    // Work ahead of a request reads for the pass and leaves the delivery first.
    assert.deepEqual(deliver(at("src", "a.ts"), false).asked, whole);
    const first = deliver(at("src", "a.ts"));
    assert.deepEqual(first.asked, []);
    const absent = path.join("src", "deep", "tsconfig.json");
    assert.deepEqual(deliver(at("src", "deep", "c.ts")).asked, [
      `read ${absent}`,
      `stat ${absent}`,
      `stat ${absent}`,
    ]);

    // An edit inside the pass leaves the state the pass routes by.
    fs.writeFileSync(at("tsconfig.json"), `// edited\n${solution}`);
    const second = deliver(at("src", "b.ts"));
    assert.deepEqual(second.asked, []);
    assert.deepEqual(second.inputs, first.inputs);
    const stateOf = (inputs: readonly TtscWatchInput[]) =>
      inputs.find((input) => input.file === at("tsconfig.json"))!.evidence!
        .state;
    assert.deepEqual(stateOf(second.inputs), {
      codec: "host",
      hash: digest(solution),
    });
    // A repeated delivery and the next pass read the edit.
    const edited = { codec: "host", hash: digest(`// edited\n${solution}`) };
    const repeated = deliver(at("src", "b.ts"));
    assert.deepEqual(repeated.asked, whole);
    assert.deepEqual(stateOf(repeated.inputs), edited);
    beginTtscTransformBuild(cache);
    // Work ahead of the next pass's requests meets no reading of the last one.
    const next = deliver(at("src", "b.ts"), false);
    assert.deepEqual(next.asked, whole);
    assert.deepEqual(stateOf(next.inputs), edited);

    // Epochs count from one again after a reset, and readings do not.
    resetTtscTransformCache(cache);
    beginTtscTransformBuild(cache);
    assert.deepEqual(deliver(at("src", "a.ts")).asked, whole);
    resetTtscTransformCache(cache);
    beginTtscTransformBuild(cache);
    assert.deepEqual(deliver(at("src", "b.ts")).asked, whole);
  } finally {
    resetTtscTransformCache(cache);
  }

  // The config readers answer each config once for one object, the case rule
  // its files are matched by included.
  const configs: string[] = [];
  let rules = 0;
  const routing = TtscProjectRouting.create(filesystem, {
    isFile: (file) => {
      configs.push(`kind ${path.basename(file)}`);
      return isFile(file);
    },
    readEntry: (file) => {
      configs.push(`entry ${path.basename(file)}`);
      const entry = readProjectSelectionEntry(file);
      return {
        ...entry,
        policy: {
          ...entry.policy,
          get useCaseSensitiveFileNames() {
            rules += 1;
            return entry.policy.useCaseSensitiveFileNames;
          },
        },
      };
    },
  });
  route(routing, at("src", "a.ts"));
  const once = rules;
  assert.ok(once > 0);
  route(routing, at("src", "b.ts"));
  assert.equal(rules, once);
  assert.deepEqual(configs, [
    "entry tsconfig.json",
    "kind tsconfig.app.json",
    "entry tsconfig.app.json",
  ]);
}

async function deliversWithoutAskingAgain(): Promise<void> {
  const source = "export const value = 1;\n";
  const output = 'export const value = "delivered";\n';
  const config = '{"include":["src"]}\n';
  const modules = ["src/mod0.ts", "src/mod1.ts", "src/mod2.ts"];
  const root = TestProject.createProject({
    "tsconfig.json": config,
    "src/kept.txt": "",
    ...Object.fromEntries(modules.map((file) => [file, source])),
  });
  const tsconfig = path.join(root, "tsconfig.json");
  const nearer = path.join(root, "src", "tsconfig.json");
  const options = resolveOptions({});
  let asked = 0;
  const count = <T>(file: string, read: () => T): T => {
    if (file === tsconfig || file === nearer) asked += 1;
    return read();
  };
  const cache: TtscTransformCache = createTtscTransformCache({
    stat: (file) => count(file, () => fs.statSync(file)),
    readFile: (file) => count(file, () => fs.readFileSync(file)),
    realpath: (file) => count(file, () => fs.realpathSync.native(file)),
  });
  const key = createTransformCacheKey({
    aliasPaths: {},
    compilerOptions: options.compilerOptions,
    plugins: options.plugins,
    tsconfig,
  });
  const generation = observeValidationUnitGeneration(root, {
    type: "success",
    typescript: Object.fromEntries(modules.map((file) => [file, output])),
  });
  // Settled for the pass below, so admission reads no project input.
  generation.deliveryEpoch = 1;
  const handed: (readonly TtscWatchInput[])[] = [];
  const deliver = async (file: string) => {
    asked = 0;
    const result = await transformTtsc(
      path.join(root, file),
      source,
      options,
      undefined,
      cache,
      {
        project: {
          toolDirectory: path.join(root, "node_modules", "records-host"),
          register: ({ inputs }) => handed.push(inputs()),
        },
      },
    );
    assert.equal(result?.code, output);
    return asked;
  };
  try {
    beginTtscTransformBuild(cache);
    let settle!: () => void;
    cache.set(
      key,
      new Promise((resolve) => (settle = () => resolve(generation))),
    );
    // The absent nearer config appears while the project still compiles.
    const pending = deliver(modules[0]!);
    fs.writeFileSync(nearer, "{}\n");
    settle();
    assert.ok((await pending) > 0);
    const state = handed[0]!.find((input) => input.file === nearer)!.evidence!;
    assert.equal(state.missing, true, "the state that routed the module");

    for (const file of modules.slice(1)) assert.equal(await deliver(file), 0);
    assert.equal(handed[1], handed[0], "one snapshot serves the pass");
    assert.equal(handed[2], handed[0]);
  } finally {
    resetTtscTransformCache(cache);
  }
}

function preparesStorageOncePerPass(): void {
  const root = TestProject.tmpdir("ttsc-routing-storage-");
  const toolDirectory = path.join(root, "tool");
  const records = path.join(toolDirectory, "records");
  const project = { toolDirectory, register: () => undefined };
  const prepared = new Set<string>();

  // A failed attempt is not remembered.
  fs.writeFileSync(toolDirectory, "blocks the directory\n");
  prepareProjectRecordDirectories(project, prepared);
  assert.equal(prepared.size, 0);
  fs.unlinkSync(toolDirectory);
  prepareProjectRecordDirectories(project, prepared);
  assert.equal(fs.statSync(records).isDirectory(), true);

  // The pass attempts it once; another host and another pass attempt their own.
  fs.rmdirSync(records);
  prepareProjectRecordDirectories(project, prepared);
  assert.equal(fs.existsSync(records), false);
  const other = path.join(root, "other");
  prepareProjectRecordDirectories(
    { ...project, toolDirectory: other },
    prepared,
  );
  assert.equal(fs.existsSync(path.join(other, "records")), true);
  for (const pass of [new Set<string>(), undefined]) {
    prepareProjectRecordDirectories(project, pass);
    assert.equal(fs.existsSync(records), true);
    fs.rmdirSync(records);
  }
}

function recordsTheStateEachPassObserved(passes: boolean): void {
  const config = '{"include":["src"]}\n';
  const root = TestProject.createProject({
    "tsconfig.json": config,
    "solution.json": "first\n",
    "searched.json": "first\n",
    "src/mod0.ts": "",
  });
  const solution = path.join(root, "solution.json");
  const searched = path.join(root, "searched.json");
  const compile = () =>
    observeValidationUnitGeneration(root, { type: "success", typescript: {} });
  let cached = compile();
  const handed: { inputs: readonly TtscWatchInput[]; record: string }[] = [];
  const deliver = (epoch: number, files: readonly string[]) => {
    if (passes) cached.deliveryEpoch = epoch;
    assert.equal(
      notifyProjectRecord(
        {
          toolDirectory: path.join(root, "tool"),
          register: ({ inputs, record }) =>
            handed.push({ inputs: inputs(), record }),
        },
        cached,
        false,
        () => [{ file: cached.tsconfig }],
        // Each request observes for itself, as a repeated delivery does.
        files.map((file) => ({
          file,
          evidence: {
            identity: file,
            missing: false,
            state: {
              codec: "host" as const,
              hash: digest(fs.readFileSync(file, "utf8")),
            },
          },
        })),
      ),
      true,
    );
    const last = handed.at(-1)!;
    const stored = readProjectRecordFile(last.record)!;
    const hash = (file: string): string | undefined => {
      const state = stored.inputs[file]?.state;
      assert.equal(state?.codec, "host");
      // The bridge observes exactly what the record holds.
      assert.deepEqual(
        last.inputs.find((input) => input.file === file)?.evidence?.state,
        state,
      );
      return state?.codec === "host" ? state.hash : undefined;
    };
    return { inputs: last.inputs, hash };
  };

  const first = deliver(1, [solution, searched]);
  assert.equal(first.hash(solution), digest("first\n"));
  assert.equal(first.hash(cached.tsconfig), digest(config));

  // Inside the pass the state its modules were routed by stays. Without
  // passes the later observation wins.
  fs.writeFileSync(solution, "second\n");
  const same = deliver(1, [solution]);
  assert.equal(same.hash(solution), digest(passes ? "first\n" : "second\n"));
  assert.equal(same.inputs === first.inputs, passes);

  // The next pass takes the edit once and then holds one snapshot.
  const second = deliver(2, [solution]);
  assert.equal(second.hash(solution), digest("second\n"));
  assert.equal(second.hash(searched), digest("first\n"));
  assert.equal(deliver(2, [solution]).inputs, second.inputs);
  assert.equal(deliver(3, [solution]).inputs, second.inputs);

  // The next generation takes over the configs that still hold, so delivering
  // a module they route adds nothing. One that changed goes.
  cached = compile();
  const taken = deliver(3, []);
  assert.equal(taken.hash(solution), digest("second\n"));
  assert.equal(taken.hash(searched), digest("first\n"));
  assert.equal(deliver(3, [searched, solution]).inputs, taken.inputs);
  fs.writeFileSync(searched, "changed\n");
  cached = compile();
  const names = deliver(3, [solution]).inputs.map((input) => input.file);
  assert.equal(names.includes(solution), true);
  assert.equal(names.includes(searched), false);
  fs.writeFileSync(searched, "first\n");
  deliver(3, [searched]);
  if (!passes) return;

  // A config no module of the next pass consults is read by the pass.
  fs.writeFileSync(searched, "second\n");
  const third = deliver(4, [solution]);
  assert.equal(third.hash(searched), digest("second\n"));
  fs.unlinkSync(searched);
  const gone = deliver(5, []);
  assert.equal(
    gone.inputs.find((input) => input.file === searched)?.evidence?.missing,
    true,
  );
  assert.equal(gone.hash(solution), digest("second\n"));
}
