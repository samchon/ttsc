import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { WatchInputPublication } from "../../../../../packages/ttsc/src/compiler/internal/build/WatchInputPublication";
import { WorkspaceTransformPlan } from "../../../../../packages/ttsc/src/compiler/internal/build/WorkspaceTransformPlan";
import { readProjectConfig } from "../../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a watched emit over several projects' transforms asks one
 * resident host with one plan file, and never lists the Program again.
 *
 * Such an emit used to start a one-shot build for every save, and a listing
 * beside it when no check named the files: two whole Program loads for an edit
 * of one line (samchon/ttsc#2427). A resident host refuses a plan that lacks a
 * source, so a remembered list can never put a source through a wrong chain.
 *
 * 1. Emit two projects, with and without a transform of the entry's own, and edit
 *    again: one listing in all, one question a save.
 * 2. Let a source join a known project: a second question, the same plan file. Let
 *    a new project join: another plan file.
 * 3. Emit the entry alone and let a sibling's source join it.
 * 4. Break the host, and have no private place: one one-shot build over a fresh
 *    listing, and no plan file left.
 * 5. Break a package: its error stands while the Program holds it, and the emit
 *    succeeds once its source left (samchon/ttsc#2510). A watch that refuses a
 *    registration is not listed for.
 * 6. Edit known sources while a nearer config appears unreported: the owners stay.
 *    An uncertified change, another path, a member that is no file and a joined
 *    source each find it.
 * 7. Edit a project that reaches no package, with and without a chain: a new
 *    package is not looked for until something else changed.
 *
 * @evidence contracts/testing.md#behavioral-verification The production planner runs over a real workspace; the host, the build and the listing are recorded edges, and the host applies the driver's own coverage rule to the plan file it reads.
 * @evidence contracts/testing.md#independent-expectations Every owner, count and plan name follows from the authored packages and Program files.
 * @evidence contracts/testing.md#distinguishing-cases An own and an absent chain, a known and a new project, an entry alone, a broken host, a missing private directory, a refusing watch, and a broken package in and out of the Program.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace and plan directory; no compiler or host starts.
 */
export async function test_watch_emit_keeps_one_host_for_every_project(): Promise<void> {
  const config = (...labels: string[]): string =>
    JSON.stringify({
      compilerOptions: {
        plugins: labels.map((label) => ({ transform: "chain", label })),
      },
    });
  const root = fs.realpathSync.native(
    TestProject.createProject({
      "package.json": "{}",
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "tsconfig.json": "{}",
      "tsconfig.enclosed.json": '{"compilerOptions":{"rootDir":"src"}}',
      "src/index.ts": "export {};",
      "packages/engine/package.json": "{}",
      "packages/engine/tsconfig.json": config("engine"),
      "packages/engine/src/index.ts": "export {};",
      "packages/engine/src/helper.ts": "export {};",
      "packages/view/package.json": "{}",
      "packages/view/tsconfig.json": config("view"),
      "packages/view/src/index.ts": "export {};",
    }),
  );
  const plans = TestProject.tmpdir("ttsc-watch-plans-");
  const at = (...parts: string[]): string => path.join(root, ...parts);
  const entry = at("src", "index.ts");
  const engine = at("packages", "engine", "src", "index.ts");
  const helper = at("packages", "engine", "src", "helper.ts");
  const view = at("packages", "view", "src", "index.ts");
  const library = at("node_modules", "lib.d.ts");
  const schema = at("packages", "engine", "schema.json");
  const selected = BuildExecution.resolveExecutionContext({
    binary: process.execPath,
    cwd: root,
    plugins: false,
  });
  const linked: ITtscLoadedNativePlugin = {
    binary: process.execPath,
    capabilities: { fileTransformProjects: true, residentBuild: true },
    config: { transform: "chain", label: "app" },
    kind: "linked",
    source: at("plugin"),
    stage: "transform",
  };

  interface Plan {
    entries: number[];
    projects: { sources: string[]; tsconfig: string }[];
    unowned: string[];
  }
  /** The chain each source of a plan goes through, or the Program's rest. */
  const owners = (plan: Plan): Record<string, string> =>
    Object.fromEntries([
      ...plan.unowned.map((file) => [path.relative(root, file), "entry"]),
      ...plan.projects.flatMap(({ sources, tsconfig }) =>
        sources.map((file) => [
          path.relative(root, file),
          path.basename(path.dirname(tsconfig)),
        ]),
      ),
    ]) as Record<string, string>;
  const named = (
    ...files: [file: string, owner: string][]
  ): Record<string, string> =>
    Object.fromEntries(
      files.map(([file, owner]) => [path.relative(root, file), owner]),
    );

  /** One watch over its own selection. */
  const open = (compilers: ITtscLoadedNativePlugin[], base = selected) => {
    const execution = { ...base };
    const state = {
      broken: false,
      checked: false,
      closed: false,
      edited: undefined as readonly string[] | undefined,
      homeless: false,
      program: [entry, engine, library],
      unloadable: false,
    };
    const calls = { asks: 0, builds: 0, listings: 0, loads: 0 };
    const names: string[] = [];
    let written: Record<string, string> | undefined;
    let labels: unknown[] = [];
    let inputs: Readonly<Record<string, string>> = {};
    const read = (file: string): Plan =>
      JSON.parse(fs.readFileSync(file, "utf8")) as Plan;
    const reply = (extra: Partial<TtscBuildResult> = {}): TtscBuildResult => ({
      diagnostics: [],
      status: 0,
      stderr: "",
      stdout: "",
      ...extra,
    });
    const save = async () => {
      calls.asks = calls.builds = calls.listings = calls.loads = 0;
      names.length = 0;
      written = undefined;
      const result = await WatchInputPublication.runAsync(
        WorkspaceTransformPlan.emit(
          {
            editedFiles: state.edited,
            onWorkspaceInputs: (observed) => {
              inputs = observed;
            },
            onWorkspaceSources: async () => {
              if (state.closed) throw new Error("watch closed");
            },
            residentBuild: async (options, context) => {
              ++calls.asks;
              const file = options.env?.TTSC_LINKED_TRANSFORM_PROJECTS;
              if (file === undefined)
                return reply({ programFiles: state.program });
              names.push(path.basename(file));
              if (state.broken) return undefined;
              const owned = owners(read(file));
              const programFiles = state.program;
              // The driver's rule: nothing is written for an unnamed source.
              const covered = programFiles
                .filter((member) => member !== library)
                .every((member) => path.relative(root, member) in owned);
              if (!covered) return reply({ programFiles, status: 3 });
              written = owned;
              labels = context.nativePlugins.map(({ config }) => config.label);
              return reply({
                hostInputHashes: { [schema]: null },
                hostInputs: [schema],
                programFiles,
              });
            },
            residentPlanFile: (name) =>
              state.homeless ? undefined : path.join(plans, name),
          },
          execution,
          compilers,
          {
            build: (options, _context, transforms) => {
              ++calls.builds;
              const file = options.env?.TTSC_LINKED_TRANSFORM_PROJECTS;
              names.push(file === undefined ? "" : file);
              written = file === undefined ? {} : owners(read(file));
              labels = transforms.map(({ config }) => config.label);
              return reply();
            },
            *load(tsconfig, publish) {
              ++calls.loads;
              yield publish?.([linked.source]);
              if (state.unloadable) throw new Error("config refused");
              const project = readProjectConfig({ tsconfig });
              return {
                descriptorReadsDeclared: true,
                discoveryInputsComplete: true,
                hostInputHashes: {
                  [tsconfig]: createHash("sha256")
                    .update(fs.readFileSync(tsconfig))
                    .digest("hex"),
                },
                hostInputRealpaths: {},
                hostInputs: [tsconfig],
                project,
                workspace: {
                  environment: () => undefined,
                  link: () => process.execPath,
                  plugins: project.compilerOptions.plugins.map((config) => ({
                    ...linked,
                    config,
                  })),
                },
              };
            },
            files: state.checked ? state.program : undefined,
            sources: () => {
              ++calls.listings;
              return state.program;
            },
          },
        ),
      );
      // Without a chain the upstream compiler emits and reports its files.
      if (result === undefined) {
        assert.equal(compilers.length, 0);
        assert.equal(
          WorkspaceTransformPlan.confirm(execution, state.program),
          false,
        );
      } else assert.equal(result.status, 0);
      return { ...calls };
    };
    return {
      calls,
      inputs: () => inputs,
      labels: () => labels,
      names,
      save,
      state,
      written: () => written,
    };
  };

  for (const own of [[linked], []]) {
    // 1. The first cycle lists; every later one asks once.
    const watch = open(own);
    const app = own.length === 0 ? [] : ["app"];
    const both = named([entry, "entry"], [engine, "engine"]);
    assert.deepEqual(await watch.save(), {
      asks: 1,
      builds: 0,
      listings: 1,
      loads: 1,
    });
    assert.deepEqual(watch.written(), both);
    assert.deepEqual(watch.labels(), [...app, "engine"]);
    assert.equal(watch.inputs()[schema], "missing");
    const [first] = watch.names;
    assert.deepEqual(await watch.save(), {
      asks: 1,
      builds: 0,
      listings: 0,
      loads: 0,
    });
    assert.deepEqual(watch.written(), both);
    assert.deepEqual(watch.names, [first], "the host keeps its plan file");

    // 2. A source of a known project, then a new project.
    watch.state.program = [entry, engine, helper, library];
    assert.deepEqual(await watch.save(), {
      asks: 2,
      builds: 0,
      listings: 0,
      loads: 0,
    });
    assert.deepEqual(watch.names, [first, first]);
    assert.deepEqual(watch.written(), {
      ...both,
      ...named([helper, "engine"]),
    });
    watch.state.program = [entry, engine, view, library];
    assert.deepEqual(await watch.save(), {
      asks: 2,
      builds: 0,
      listings: 0,
      loads: 2,
    });
    assert.deepEqual(watch.written(), { ...both, ...named([view, "view"]) });
    assert.deepEqual(watch.labels(), [...app, "engine", "view"]);
    assert.equal(watch.names[0], first);
    assert.notEqual(watch.names[1], first, "another chain is another host's");
    assert.equal((await watch.save()).asks, 1);

    // 4. Nothing checks a remembered list once no host answers.
    watch.state.broken = true;
    watch.state.program = [entry, engine, library];
    const fallen = await watch.save();
    assert.deepEqual(
      [fallen.asks, fallen.builds, fallen.listings],
      [1, 1, 1],
      JSON.stringify(fallen),
    );
    assert.deepEqual(watch.written(), both);
    assert.equal(fs.existsSync(watch.names.at(-1)!), false);
    watch.state.broken = false;
    watch.state.homeless = true;
    const homeless = await watch.save();
    assert.deepEqual([homeless.asks, homeless.builds], [0, 1]);
  }

  // 3. The entry's own chain is checked against the Program as well.
  const alone = open([linked]);
  alone.state.program = [entry, library];
  assert.deepEqual(await alone.save(), {
    asks: 1,
    builds: 0,
    listings: 1,
    loads: 0,
  });
  assert.deepEqual(alone.written(), named([entry, "entry"]));
  alone.state.program = [entry, engine, library];
  assert.deepEqual(await alone.save(), {
    asks: 2,
    builds: 0,
    listings: 0,
    loads: 1,
  });
  assert.deepEqual(
    alone.written(),
    named([entry, "entry"], [engine, "engine"]),
  );
  alone.state.program = [entry, library];
  await alone.save();
  assert.deepEqual((await alone.save()).asks, 1);
  assert.deepEqual(alone.written(), named([entry, "entry"]));
  assert.deepEqual(alone.labels(), ["app"]);
  alone.state.broken = true;
  const own = await alone.save();
  assert.deepEqual([own.asks, own.builds, own.listings], [1, 1, 1]);
  assert.deepEqual(alone.names.at(-1), "", "an entry alone needs no plan");

  // 5. A refusing watch ends the emit at once. A package that fails is listed
  // again: it fails while the Program holds it and counts no more after that.
  const broken = open([linked]);
  await broken.save();
  broken.state.closed = true;
  await assert.rejects(broken.save(), /watch closed/);
  assert.equal(broken.calls.listings, 0);
  broken.state.closed = false;
  fs.appendFileSync(at("packages", "engine", "tsconfig.json"), "\n");
  broken.state.unloadable = true;
  await assert.rejects(broken.save(), /config refused/);
  assert.equal(broken.calls.listings, 1);
  broken.state.program = [entry, library];
  assert.deepEqual(await broken.save(), {
    asks: 1,
    builds: 0,
    listings: 1,
    loads: 1,
  });
  assert.deepEqual(broken.written(), named([entry, "entry"]));

  // 6. A nearer config that nobody reported tells whether the disk was asked.
  const nearer = at("packages", "engine", "src", "tsconfig.json");
  const steady = open([linked]);
  for (const move of [
    () => (steady.state.edited = undefined),
    () => (steady.state.edited = [entry, nearer]),
    // The library is a member, but no file lies there.
    () => (steady.state.edited = [library]),
    () => (steady.state.program = [entry, engine, helper, library]),
  ]) {
    fs.rmSync(nearer, { force: true });
    steady.state.edited = undefined;
    steady.state.program = [entry, engine, library];
    await steady.save();
    assert.deepEqual(
      steady.written(),
      named([entry, "entry"], [engine, "engine"]),
    );
    const asked = steady.inputs();
    assert.equal(asked[nearer], "missing");
    fs.writeFileSync(nearer, config("nearer"));
    steady.state.edited = [entry, engine];
    await steady.save();
    assert.deepEqual(
      steady.written(),
      named([entry, "entry"], [engine, "engine"]),
      "an edit of known sources moves no owner",
    );
    assert.deepEqual(steady.inputs(), asked, "the watch keeps what decided it");
    move();
    await steady.save();
    assert.equal(
      steady.written()?.[path.relative(root, engine)],
      "src",
      `asked again: ${move.toString()}`,
    );
  }
  fs.rmSync(nearer);

  // 7. A project whose root reaches no package lists none for an edit.
  const enclosed = BuildExecution.resolveExecutionContext({
    binary: process.execPath,
    cwd: root,
    plugins: false,
    tsconfig: "tsconfig.enclosed.json",
  });
  const extra = at("packages", "extra", "package.json");
  for (const own of [[linked], []]) {
    const watch = open(own, enclosed);
    watch.state.program = [entry, library];
    await watch.save();
    const asked = watch.inputs();
    assert.equal(asked[extra], undefined);
    fs.mkdirSync(path.dirname(extra));
    fs.writeFileSync(extra, "{}");
    watch.state.edited = [entry];
    await watch.save();
    assert.deepEqual(watch.inputs(), asked);
    watch.state.edited = undefined;
    await watch.save();
    assert.equal(watch.inputs()[extra], "file");
    // Files that a check names are asked about, wherever they lie.
    watch.state.edited = [entry];
    watch.state.program = [entry, engine, library];
    watch.state.checked = true;
    await watch.save();
    assert.deepEqual(
      watch.written(),
      named([entry, "entry"], [engine, "engine"]),
    );
    fs.rmSync(path.dirname(extra), { recursive: true });
  }
}
