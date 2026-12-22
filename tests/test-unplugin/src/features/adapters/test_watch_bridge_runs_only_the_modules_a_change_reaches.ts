import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";

import type { HostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/HostWatchBridge";
import { differingWatchInputs } from "../../../../../packages/unplugin/src/core/bridge/differingWatchInputs";
import { openHostWatchBridge } from "../../../../../packages/unplugin/src/core/bridge/openHostWatchBridge";
import { projectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/projectRecordFile";
import { projectSignals } from "../../../../../packages/unplugin/src/core/bridge/projectSignals";
import { readProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/readProjectRecordFile";
import { registerProjectRecord } from "../../../../../packages/unplugin/src/core/bridge/registerProjectRecord";
import { writeProjectRecordFile } from "../../../../../packages/unplugin/src/core/bridge/writeProjectRecordFile";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { pathIdentityKey } from "../../../../../packages/unplugin/src/core/transform/filesystem/pathIdentityKey";
import { hostInputStateHash } from "../../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import { captureCompilerArguments } from "../../../../../packages/unplugin/src/core/transform/tsconfig/captureCompilerArguments";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { MISSING_INPUT_STATE } from "../../../../../packages/unplugin/src/core/transform/validation/MISSING_INPUT_STATE";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";
import { createScriptedTimers } from "../../internal/createScriptedTimers";

/**
 * Verifies which files a watch bridge moves for a change, and when, by counting
 * every move of every file its host depends on (samchon/ttsc#2669).
 *
 * All modules of a project shared one file, so one edit ran all of them. The
 * delivery wrote that file while the host was still building, so it ran them
 * twice.
 *
 * The project has the modules `a`, `b` and `c`. `c` imports `a`, `b` reads
 * `types.d.ts`, all read `global.d.ts`, and nothing reads `loose.d.ts`.
 *
 * 1. Host with one signal per module: edit each input, and assert which signals
 *    move, that no delivery moves one or looks at one twice, and that none
 *    moves inside a build unless the change arrived during it.
 * 2. Host that asks before it serves a cached module: assert that one signal
 *    starts its build and that only the reached module is refused.
 * 3. Two worker processes with the same modules: assert that the delivery of one
 *    ends the requests of the other.
 * 4. Session restored from the host's cache: assert that its first change runs the
 *    whole project once and later ones the modules they reach. Let two
 *    compilers share a generation: assert that only the first tells a restored
 *    module.
 * 5. Assert what stands in for a signal that cannot be created, and that a
 *    vanished module's signal is removed.
 * 6. Change what all modules read, with one host and with two workers: assert that
 *    one file moves, and that an answer from before that move ends no request.
 *    Take the module paths out of the signals of a restored session: assert
 *    that a change still finds its reader, so none of them was opened
 *    (samchon/ttsc#2831).
 * 7. Let the module that is to compile a change leave the build, then all of them,
 *    and let a change reach restored modules only by the new graph: assert
 *    which signals move in its place. Deliver a module for the first time after
 *    the change it reads, then delete both: assert that it owes a run, and that
 *    nothing is due afterwards.
 * 8. Let the routing config of another folder join between two deliveries of one
 *    build: assert that no delivered module runs again, and that all do once a
 *    generation lacks it.
 *
 * @evidence contracts/testing.md#behavioral-verification The real bridge, registration and signal files run over a temporary project. Every assertion reads the files a host would watch.
 * @evidence contracts/testing.md#independent-expectations Each expected list is written from the import relations above, and each moment from when a host takes its baseline.
 * @evidence contracts/testing.md#distinguishing-cases A leaf, an imported module, a declaration, an unread input, a failed delivery, a dropped and a deleted module, and changes before, during and after a build, in each kind of host.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. Changes are reported through the bridge's own entry, timers are scripted, and no process, bundler or native watch opens.
 */
export async function test_watch_bridge_runs_only_the_modules_a_change_reaches(): Promise<void> {
  await assertModuleSignals();
  await assertProjectSignal();
  await assertPooledWorkers();
  await assertRestoredSession();
  await assertSharedGeneration();
  await assertProjectWideChange();
  await assertUnopenedSignals();
  await assertUnreadChange();
  await assertRoutingConfig();
  assertRefusedSignals();
  assertDifferingInputs();
}

const MODULES = ["a.ts", "b.ts", "c.ts"] as const;
type Module = (typeof MODULES)[number];
type Host = NonNullable<Parameters<typeof openHostWatchBridge>[4]>;

/** One project, its record and the files its hosts watch. */
function createProject() {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-unplugin-module-signals-"),
  );
  const source = (name: string): string => path.join(root, "src", name);
  const names = [...MODULES, "types.d.ts", "loose.d.ts", "global.d.ts"];
  TestProject.writeFiles(
    root,
    Object.fromEntries(names.map((name) => [`src/${name}`, `// ${name} 0\n`])),
  );
  const tsconfig = path.join(root, "tsconfig.json");
  fs.writeFileSync(tsconfig, "{}");
  const record = projectRecordFile(path.join(root, ".ttsc"), tsconfig);
  /** Write the record of a generation that read `inputs`. */
  const state = (inputs: readonly TtscWatchInput[]): void =>
    void writeProjectRecordFile(record, {
      compilerArguments: captureCompilerArguments(resolveCompilerEnvironment()),
      inputs: Object.fromEntries(
        inputs.map(({ evidence, file }) => [file, evidence!]),
      ),
      membership: null,
      root,
      signal: 0,
      tsconfig,
    });
  state([]);

  const reached = new Map<string, readonly string[]>([
    [source("a.ts"), [source("c.ts")]],
    [source("types.d.ts"), [source("b.ts")]],
    [source("global.d.ts"), MODULES.map(source)],
  ]);
  /** What a compile of the current files hands over. */
  const compile = () => {
    const identities = createHostPathIdentityContext();
    const inputs: TtscWatchInput[] = names
      .map(source)
      .filter((file) => fs.existsSync(file))
      .map((file) => ({
        evidence: {
          identity: pathIdentityKey(file, identities),
          missing: false,
          state: { codec: "host" as const, hash: hostInputStateHash(file)! },
        },
        file,
      }));
    const graph = new Map(reached);
    return {
      affected: (file: string, changed: ReadonlySet<string>): boolean =>
        [...changed].some((input) => graph.get(input)?.includes(file)),
      inputs,
    };
  };

  const watched = new Map<string, string>([
    ["project", projectSignals.ofProject(record)],
    ...MODULES.map(
      (name) => [name, projectSignals.ofModule(record, source(name))] as const,
    ),
  ]);
  const seen = new Map<string, string>();
  /** The watched files that moved since the last look. */
  const moved = (): string[] =>
    [...watched]
      .filter(([name, file]) => {
        if (!fs.existsSync(file)) return false;
        const text = fs.readFileSync(file, "utf8");
        const before = seen.get(name);
        seen.set(name, text);
        return before !== undefined && before !== text;
      })
      .map(([name]) => name);

  let edits = 0;
  return {
    compile,
    edit: (name: string): string => {
      edits += 1;
      fs.writeFileSync(source(name), `// ${name} ${edits}\n`);
      return source(name);
    },
    moved,
    /** Let all modules read an input from the next compile on. */
    readByAll: (name: string): void =>
      void reached.set(source(name), MODULES.map(source)),
    record,
    root,
    source,
    state,
    watched,
  };
}

type Project = ReturnType<typeof createProject>;

/** One host over a project: a bridge, its clock and its deliveries. */
function openHost(project: Project, host: Host) {
  const timers = createScriptedTimers();
  const bridge: HostWatchBridge = openHostWatchBridge(
    project.root,
    {
      caseSensitive: () => true,
      later: timers.later,
      poll: () => ({ close: () => undefined }),
      watch: () => ({ close: () => undefined }),
    },
    false,
    undefined,
    host,
  );
  let startedAt = 0;
  let generation = project.compile();
  const deliver = (name: Module, failed = false): string | undefined => {
    const handed: string[] = [];
    const looked: string[] = [];
    const existing = new Set(
      [...project.watched.values()].filter((file) => fs.existsSync(file)),
    );
    const state = registerProjectRecord({
      addWatchFile: () => assert.fail("a module host takes no record"),
      bridge: { instance: bridge, startedAt },
      look: (file) => {
        looked.push(file);
        return fs.lstatSync(file, { throwIfNoEntry: false });
      },
      module: {
        file: project.source(name),
        ...(host.modules === true
          ? { watchModule: (file: string) => void handed.push(file) }
          : {}),
        watchProject: (file) => void handed.push(file),
      },
      registration: {
        affected: generation.affected,
        failed,
        inputs: () => generation.inputs,
        record: project.record,
      },
    });
    assert.deepEqual(
      handed,
      host.modules === true
        ? [project.watched.get("project"), project.watched.get(name)]
        : [project.watched.get("project")],
    );
    if (handed.every((file) => existing.has(file)))
      assert.deepEqual(looked, handed, "one look at each signal it hands over");
    return state;
  };
  return {
    advance: (milliseconds: number): string[] => {
      timers.advance(milliseconds);
      return project.moved();
    },
    begin: (): void => {
      startedAt = bridge.begin();
      generation = project.compile();
    },
    bridge,
    /**
     * Compile the files as they are now, inside the build that runs, or take
     * the generation another compiler of the process has.
     */
    compile: (shared = project.compile()): typeof generation =>
      (generation = shared),
    deliver,
    /** One build that delivers `names` and reports its end. */
    build: (...names: Module[]): Map<Module, string | undefined> => {
      startedAt = bridge.begin();
      generation = project.compile();
      const states = new Map(names.map((name) => [name, deliver(name)]));
      bridge.compiled(host.modules === true ? () => true : undefined);
      return states;
    },
    hear: (name: string): string[] => {
      bridge.changed(project.edit(name));
      return project.moved();
    },
    owes: (name: Module, state: string | undefined): boolean =>
      bridge.owes(project.record, { file: project.source(name), state }),
  };
}

const LONG = 3_600_000;

async function assertModuleSignals(): Promise<void> {
  const project = createProject();
  const host = openHost(project, { modules: true, passes: true });
  const settled = (label: string): void => {
    assert.deepEqual(project.moved(), [], `${label}: a delivery moves nothing`);
    assert.deepEqual(host.advance(LONG), [], `${label}: nothing is owed`);
  };
  try {
    const first = host.build(...MODULES);
    // A module an adapter without signals delivered depends on the record.
    assert.equal(readProjectRecordFile(project.record)?.signal, 1);
    for (const [name, file] of project.watched)
      assert.ok(
        fs.statSync(file).mtimeMs < performance.timeOrigin,
        `${name}: a new signal is older than the build that names it`,
      );
    settled("the first build");
    assert.equal(host.owes("a.ts", first.get("a.ts")), false);

    // A declaration runs its reader, and again until a build begins.
    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"]);
    assert.equal(host.owes("b.ts", first.get("b.ts")), true);
    assert.equal(host.owes("a.ts", first.get("a.ts")), false);
    assert.deepEqual(host.advance(49), []);
    assert.deepEqual(host.advance(1), ["b.ts"]);
    assert.deepEqual(host.advance(200), ["b.ts"], "with a growing delay");
    host.begin();
    assert.deepEqual(host.advance(LONG), [], "no request inside a build");
    host.deliver("b.ts");
    host.bridge.compiled(() => true);
    settled("a declaration");

    // A module the host watches itself is only asked for when it stays away.
    assert.deepEqual(host.hear("b.ts"), []);
    assert.deepEqual(host.advance(999), []);
    assert.deepEqual(host.advance(1), ["b.ts"]);
    host.build("b.ts");
    settled("a leaf");
    assert.deepEqual(host.hear("a.ts"), ["c.ts"], "its importer runs too");
    host.build("a.ts", "c.ts");
    settled("an imported module");

    // The change arrives after the build delivered its reader.
    host.begin();
    host.deliver("b.ts");
    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"]);
    assert.equal(host.deliver("b.ts"), undefined, "still the older state");
    assert.deepEqual(host.advance(LONG), []);
    host.bridge.compiled(() => true);
    assert.deepEqual(host.advance(50), ["b.ts"]);
    host.build("b.ts");
    settled("a change during a build");

    // The compile reads a change that no watcher has reported.
    project.edit("types.d.ts");
    host.begin();
    host.deliver("a.ts");
    assert.deepEqual(project.moved(), ["b.ts"]);
    host.deliver("b.ts");
    host.bridge.compiled(() => true);
    settled("an unreported change");

    // Only a compile shows whether an unread input is read now.
    assert.deepEqual(host.hear("loose.d.ts"), [], "its host may build anyway");
    assert.deepEqual(host.advance(999), []);
    assert.deepEqual(host.advance(1), ["a.ts"], "one module probes");
    host.build("a.ts");
    settled("an unread input");

    // Any change may repair a module that failed.
    host.begin();
    host.deliver("b.ts", true);
    host.bridge.compiled(() => true);
    settled("a failure");
    assert.deepEqual(host.hear("a.ts"), ["b.ts", "c.ts"]);
    host.build(...MODULES);
    settled("a repair");

    // A module that left the build, and one that left the disk.
    host.begin();
    host.bridge.compiled((file) => file !== project.watched.get("c.ts"));
    assert.deepEqual(host.hear("a.ts"), ["c.ts"], "a cache may still hold it");
    host.build("a.ts");
    settled("a module outside the build");
    host.bridge.changed(project.edit("b.ts"));
    fs.unlinkSync(project.source("b.ts"));
    settled("a deleted module");
    assert.equal(readProjectRecordFile(project.record)?.signal, 1);

    // `ttsc clean` beside the running session takes the files, not the runs.
    host.build("a.ts", "c.ts");
    fs.rmSync(path.dirname(project.record), { recursive: true });
    assert.deepEqual(host.hear("a.ts"), ["c.ts"]);
  } finally {
    await host.bridge.close();
  }
}

async function assertProjectSignal(): Promise<void> {
  const project = createProject();
  const host = openHost(project, { passes: true });
  try {
    const states = host.build(...MODULES);
    const ask = (name: Module): boolean => host.owes(name, states.get(name));
    const settle = (name: Module): void => {
      states.set(name, host.deliver(name));
    };
    assert.deepEqual(
      [...project.watched.values()].filter((file) => fs.existsSync(file)),
      [project.watched.get("project")],
      "no file is made that no host watches",
    );
    assert.deepEqual(project.moved(), []);

    assert.deepEqual(host.hear("types.d.ts"), ["project"]);
    assert.deepEqual(MODULES.map(ask), [false, true, false]);
    assert.deepEqual(host.advance(50), ["project"]);
    host.begin();
    settle("b.ts");
    host.bridge.compiled();
    assert.deepEqual(MODULES.map(ask), [false, false, false]);
    assert.deepEqual(host.advance(LONG), []);

    // The host builds for a module of its own, and asks about the importer.
    assert.deepEqual(host.hear("a.ts"), []);
    host.begin();
    assert.equal(ask("c.ts"), true);
    settle("a.ts");
    settle("c.ts");
    host.bridge.compiled();
    assert.deepEqual(host.advance(LONG), []);

    // A build that has yet to reach the module needs no second one.
    host.begin();
    assert.deepEqual(host.hear("types.d.ts"), []);
    host.compile();
    settle("b.ts");
    host.bridge.compiled();
    assert.deepEqual(host.advance(LONG), []);

    // The module that shows what an unread input reaches is as current as the
    // others until it is asked, and another takes over if the host dropped it.
    assert.deepEqual(host.hear("loose.d.ts"), []);
    host.begin();
    assert.deepEqual(MODULES.map(ask), [false, false, false]);
    host.bridge.compiled();
    assert.deepEqual(host.advance(50), ["project"]);
    assert.deepEqual(MODULES.map(ask), [true, false, false]);
    host.begin();
    host.bridge.compiled();
    assert.deepEqual(host.advance(50), ["project"]);
    assert.deepEqual(MODULES.map(ask), [true, true, false]);
    host.begin();
    settle("b.ts");
    host.bridge.compiled();
    assert.deepEqual(host.advance(LONG), []);

    // One that served the module already does.
    host.begin();
    assert.equal(ask("b.ts"), false);
    assert.deepEqual(host.hear("types.d.ts"), ["project"]);
    host.bridge.compiled();
    assert.deepEqual(host.advance(50), ["project"]);

    // A failed build is not repeated, and its modules stay refused.
    host.begin();
    host.bridge.compiled(undefined, false);
    assert.deepEqual(host.advance(LONG), []);
    assert.equal(ask("b.ts"), true);

    // A host that dropped the reached module compiled nothing, so another one
    // shows what the change reaches now.
    assert.equal(host.bridge.owes(project.record), true);
    host.begin();
    host.bridge.compiled();
    assert.deepEqual(host.advance(50), ["project"]);
    assert.equal(ask("c.ts"), true);
    host.begin();
    settle("c.ts");
    host.bridge.compiled();
    assert.equal(host.bridge.owes(project.record), false);
    assert.deepEqual(host.advance(LONG), []);
    assert.equal(ask("b.ts"), true, "it runs when it returns");
    fs.rmSync(path.dirname(project.record), { recursive: true });
    assert.deepEqual(host.hear("a.ts"), ["project"], "after a clean");

    // It drops the last module too, and what its cache holds is asked at once.
    host.begin();
    host.bridge.compiled();
    assert.deepEqual(project.moved(), ["project"]);
    host.begin();
    host.bridge.compiled();
    assert.deepEqual(host.advance(LONG), [], "a build answers it");
  } finally {
    await host.bridge.close();
  }
}

async function assertPooledWorkers(): Promise<void> {
  const project = createProject();
  const workers = [0, 1].map(() =>
    openHost(project, { modules: true, pooled: true }),
  );
  const [one, other] = workers as [
    ReturnType<typeof openHost>,
    ReturnType<typeof openHost>,
  ];
  try {
    for (const worker of workers) {
      worker.begin();
      worker.deliver("b.ts");
    }
    project.moved();
    assert.deepEqual(one.hear("types.d.ts"), ["b.ts"]);
    other.bridge.changed(project.source("types.d.ts"));
    assert.deepEqual(project.moved(), ["b.ts"]);
    one.begin();
    project.state(project.compile().inputs);
    one.deliver("b.ts");
    assert.deepEqual(other.advance(LONG), [], "one delivery answers both");
    assert.deepEqual(one.hear("types.d.ts"), ["b.ts"]);
    assert.deepEqual(one.advance(50), ["b.ts"], "an older one does not");

    // One compile of any worker shows what an unread input reaches now.
    assert.deepEqual(other.hear("loose.d.ts"), []);
    project.state(project.compile().inputs);
    assert.deepEqual(other.advance(LONG), [], "the record states the input");
    assert.deepEqual(other.hear("loose.d.ts"), []);
    assert.deepEqual(other.advance(1_000), ["b.ts"], "it states an older one");
  } finally {
    for (const worker of workers) await worker.bridge.close();
  }
}

async function assertRestoredSession(): Promise<void> {
  const project = createProject();
  const last = openHost(project, { modules: true, passes: true });
  last.build(...MODULES);
  await last.bridge.close();
  const host = openHost(project, { modules: true, passes: true });
  try {
    // A build start hands the bridge the record, and no module runs.
    host.bridge.register(project.record, project.compile().inputs);
    project.moved();
    assert.deepEqual(host.hear("types.d.ts"), ["project"]);
    host.build("a.ts");
    assert.deepEqual(project.moved(), [], "every module runs already");

    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"]);
    assert.deepEqual(host.advance(1_000), ["a.ts"], "another host may hold b");
    host.build("a.ts");
    assert.deepEqual(project.moved(), [], "b was told of this change");

    // The signal of a module that no longer exists goes with it.
    fs.unlinkSync(project.source("c.ts"));
    const known = new Map<string, string | undefined>();
    projectSignals.list(project.record, known);
    assert.deepEqual(
      new Set(known.values()),
      new Set([project.source("a.ts"), project.source("b.ts")]),
    );
    assert.equal(fs.existsSync(project.watched.get("c.ts")!), false);
    projectSignals.list(project.record, known, () =>
      assert.fail("no path is collected for signals that are known"),
    );
    projectSignals.remove(project.record);
    assert.deepEqual(fs.readdirSync(path.dirname(project.record)), [
      path.basename(project.record),
    ]);
  } finally {
    await host.bridge.close();
  }
}

/** Compilers that share a generation tell its restored modules once. */
async function assertSharedGeneration(): Promise<void> {
  const project = createProject();
  const last = openHost(project, { modules: true, passes: true });
  last.build(...MODULES);
  await last.bridge.close();
  const compilers = [0, 1].map(() =>
    openHost(project, { modules: true, passes: true }),
  );
  try {
    for (const compiler of compilers) compiler.build("a.ts");
    project.moved();
    project.edit("types.d.ts");
    const generation = project.compile();
    for (const [index, told] of [["b.ts"], []].entries()) {
      const compiler = compilers[index]!;
      compiler.begin();
      compiler.compile(generation);
      compiler.deliver("a.ts");
      assert.deepEqual(project.moved(), told, `compiler ${index}`);
    }
  } finally {
    for (const compiler of compilers) await compiler.bridge.close();
  }
}

/** A change that reaches all modules costs one write, not one per module. */
async function assertProjectWideChange(): Promise<void> {
  const project = createProject();
  const host = openHost(project, { modules: true, passes: true });
  try {
    host.build(...MODULES);
    project.moved();
    assert.deepEqual(host.hear("global.d.ts"), ["project"]);
    assert.deepEqual(host.advance(50), ["project"], "nor does a retry");
    host.build(...MODULES);
    assert.deepEqual(host.advance(LONG), []);

    // A module this build has still to run needs no second run.
    host.begin();
    for (const name of MODULES) host.deliver(name);
    assert.deepEqual(host.hear("global.d.ts"), [...MODULES]);
  } finally {
    await host.bridge.close();
  }

  const shared = createProject();
  const [one, other] = [0, 1].map(() =>
    openHost(shared, { modules: true, pooled: true }),
  ) as [ReturnType<typeof openHost>, ReturnType<typeof openHost>];
  try {
    one.begin();
    one.deliver("a.ts");
    other.begin();
    other.deliver("b.ts");
    shared.moved();
    assert.deepEqual(one.hear("global.d.ts"), ["project"]);
    other.bridge.changed(shared.source("global.d.ts"));
    assert.deepEqual(shared.moved(), ["project"]);
    one.begin();
    shared.state(shared.compile().inputs);
    one.deliver("a.ts");
    assert.deepEqual(other.advance(50), ["b.ts"], "its answer is older");
    one.deliver("b.ts");
    assert.deepEqual(other.advance(LONG), []);
  } finally {
    for (const worker of [one, other]) await worker.bridge.close();
  }
}

/**
 * A change waits until a compile has read it, whichever module was asked for
 * that compile and whatever the change reaches afterwards (samchon/ttsc#2841).
 */
async function assertUnreadChange(): Promise<void> {
  const project = createProject();
  const last = openHost(project, { modules: true, passes: true });
  last.build(...MODULES);
  await last.bridge.close();
  const host = openHost(project, { modules: true, passes: true });
  const without =
    (...names: Module[]) =>
    (file: string): boolean =>
      !names.some((name) => file === project.watched.get(name));
  try {
    // The host restored `b` and `c`. Only the new graph reaches them.
    host.build("a.ts");
    project.moved();
    project.readByAll("loose.d.ts");
    assert.deepEqual(host.hear("loose.d.ts"), []);
    assert.deepEqual(host.advance(1_000), ["a.ts"]);
    host.build("a.ts");
    assert.deepEqual(project.moved(), ["b.ts", "c.ts"]);
    host.build(...MODULES);
    assert.deepEqual(host.advance(LONG), []);

    // The module that was to compile the change leaves the build.
    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"]);
    host.begin();
    host.bridge.compiled(without("b.ts"));
    project.moved();
    assert.deepEqual(host.advance(50), ["a.ts"]);
    host.build("a.ts", "c.ts");
    assert.deepEqual(host.advance(LONG), []);

    // So do all, while the host's cache still holds them.
    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"], "from the cache");
    host.begin();
    host.bridge.compiled(() => false);
    assert.deepEqual(project.moved(), ["project"]);
    assert.deepEqual(host.advance(LONG), [], "no watcher observes it");

    // Unless another compiler of the process has a module to ask.
    const beside = openHost(project, { modules: true, passes: true });
    try {
      beside.build("a.ts");
      host.bridge.changed(project.edit("types.d.ts"));
      assert.deepEqual(project.moved(), ["b.ts"]);
    } finally {
      await beside.bridge.close();
    }
  } finally {
    await host.bridge.close();
  }

  // A module that the running build reaches first after the change was heard.
  const fresh = createProject();
  const late = openHost(fresh, { modules: true, passes: true });
  try {
    late.begin();
    late.deliver("a.ts");
    assert.deepEqual(late.hear("types.d.ts"), [], "b is not known yet");
    assert.equal(
      late.deliver("b.ts"),
      undefined,
      "delivered before the change",
    );
    late.build(...MODULES);
    fresh.moved();

    // The declaration vanishes with its only reader, so no compile is due.
    assert.deepEqual(late.hear("types.d.ts"), ["b.ts"]);
    for (const name of ["types.d.ts", "b.ts"])
      fs.unlinkSync(fresh.source(name));
    late.bridge.changed(fresh.source("types.d.ts"));
    assert.deepEqual(fresh.moved(), []);
    assert.deepEqual(late.advance(LONG), []);
  } finally {
    await late.bridge.close();
  }

  // A host that reports no build is asked for one more module each time.
  const silent = openHost(createProject(), { modules: true });
  try {
    silent.begin();
    for (const name of MODULES) silent.deliver(name);
    silent.advance(0);
    assert.deepEqual(silent.hear("loose.d.ts"), []);
    assert.deepEqual(silent.advance(1_000), ["a.ts"]);
    assert.deepEqual(silent.advance(4_000), ["a.ts", "b.ts"]);
    silent.begin();
    silent.deliver("b.ts");
    assert.deepEqual(silent.advance(LONG), [], "one compile answers all");
  } finally {
    await silent.bridge.close();
  }
}

/** A folder's routing config joins with the first module of that folder. */
async function assertRoutingConfig(): Promise<void> {
  const project = createProject();
  const host = openHost(project, { modules: true, passes: true });
  const nearer = path.join(project.root, "src", "tsconfig.json");
  const config: TtscWatchInput = {
    evidence: {
      identity: pathIdentityKey(nearer, createHostPathIdentityContext()),
      missing: true,
      state: { codec: "host", hash: MISSING_INPUT_STATE },
      unavailable: "missing",
    },
    file: nearer,
    routes: true,
  };
  try {
    host.begin();
    const { affected, inputs } = host.compile();
    const routed = {
      affected: (file: string, changed: ReadonlySet<string>): boolean =>
        changed.has(nearer) || affected(file, changed),
      inputs: [...inputs, config],
    };
    host.deliver("a.ts");
    project.moved();
    host.compile(routed);
    for (const name of ["b.ts", "c.ts"] as const) host.deliver(name);
    host.bridge.compiled(() => true);
    assert.deepEqual(project.moved(), [], "it routed no earlier module");
    assert.deepEqual(host.advance(LONG), [], "so no second build is due");

    // A generation that lost it no longer watches it for the others.
    host.begin();
    host.deliver("a.ts");
    assert.deepEqual(project.moved(), ["b.ts", "c.ts"]);
  } finally {
    await host.bridge.close();
  }
}

/** The inputs of a generation name its modules' signals. */
async function assertUnopenedSignals(): Promise<void> {
  const project = createProject();
  const last = openHost(project, { modules: true, passes: true });
  last.build(...MODULES);
  await last.bridge.close();
  for (const name of MODULES)
    fs.truncateSync(
      project.watched.get(name)!,
      "00000000-0000-0000-0000-000000000000".length,
    );
  project.moved();
  const host = openHost(project, { modules: true, passes: true });
  try {
    host.build("a.ts");
    assert.deepEqual(host.hear("types.d.ts"), ["b.ts"]);
  } finally {
    await host.bridge.close();
  }
}

/** Without a signal the module depends on the record, as it did before. */
function assertRefusedSignals(): void {
  const project = createProject();
  const signal = project.watched.get("project")!;
  assert.equal(projectSignals.move(signal), false, "nothing depends on it");
  fs.mkdirSync(signal);
  const handed: string[] = [];
  const refuse = () => assert.fail("no signal exists");
  assert.equal(
    registerProjectRecord({
      addWatchFile: (file) => void handed.push(file),
      module: {
        file: project.source("a.ts"),
        watchModule: refuse,
        watchProject: refuse,
      },
      registration: {
        failed: false,
        inputs: () => [],
        record: project.record,
      },
    }),
    undefined,
  );
  assert.deepEqual(handed, [project.record]);
  assert.throws(() => projectSignals.move(signal), /unsafe project signal/);
  assert.equal(projectSignals.recordOf(signal), project.record);
  assert.equal(
    projectSignals.recordOf(project.watched.get("a.ts")!),
    undefined,
    "a module's signal names no record",
  );
}

function assertDifferingInputs(): void {
  const policy = readProjectMembershipPolicy(
    path.join(createProject().root, "tsconfig.json"),
  );
  const input = (name: string, hash: string): TtscWatchInput => ({
    evidence: {
      identity: name,
      missing: false,
      state: { codec: "host", hash },
    },
    file: path.resolve(name),
  });
  const before = [input("kept", "1"), input("moved", "1"), input("gone", "1")];
  const after = [input("new", "1"), input("moved", "2"), input("kept", "1")];
  const membership = (digest: string): TtscWatchInput => ({
    evidence: {
      identity: "root",
      missing: false,
      state: { codec: "membership", digest, directories: [], policy },
    },
    file: path.resolve("root"),
  });
  assert.deepEqual(
    differingWatchInputs(
      [...before, membership("1")],
      [membership("2"), ...after],
    ),
    {
      files: new Set(
        ["new", "moved", "gone"].map((name) => path.resolve(name)),
      ),
      membership: true,
    },
  );
  const same = { files: new Set(), membership: false };
  assert.deepEqual(differingWatchInputs(before, [...before]), same);
  // A routing config differs from its older state, and not by joining.
  const routing = (hash: string): TtscWatchInput => ({
    ...input("routing", hash),
    routes: true,
  });
  const routed = { ...same, files: new Set([path.resolve("routing")]) };
  for (const [previous, next, expected] of [
    [[], [routing("1")], same],
    [[routing("1")], [routing("1")], same],
    [[routing("1")], [routing("2")], routed],
    [[routing("1")], [], routed],
  ] as const)
    assert.deepEqual(differingWatchInputs(previous, next), expected);
  assert.deepEqual(
    differingWatchInputs([membership("1")], [membership("1")]),
    same,
  );
  // The compiler looks for packages in the root too, so its path comes twice.
  const root = input("root", "1");
  for (const [previous, next] of [
    [
      [root, membership("1")],
      [root, membership("1")],
    ],
    [
      [membership("1"), root],
      [root, membership("1")],
    ],
  ] as const)
    assert.deepEqual(differingWatchInputs(previous, next), same);
  assert.deepEqual(
    differingWatchInputs(
      [root, membership("1")],
      [input("root", "2"), membership("1")],
    ),
    { files: new Set([path.resolve("root")]), membership: false },
  );
  assert.deepEqual(differingWatchInputs([root], [root, membership("1")]), same);
}
