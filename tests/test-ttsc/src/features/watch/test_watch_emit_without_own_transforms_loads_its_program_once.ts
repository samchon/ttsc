import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckWatchChange } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { ResidentCheckWatchSession } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a watched workspace project without transforms of its own is
 * loaded once for a save, by the compile, and still sends a source of another
 * package through that package's transforms.
 *
 * Such a project was listed before every compile, a second load of the whole
 * Program for an edit of one line (samchon/ttsc#2470). The compile itself
 * reports the same files, but only after it wrote its outputs.
 *
 * 1. Build and edit: one listing in all, one compile a save.
 * 2. Let a source of a package with a transform join: the compile's report finds
 *    it, and the package's host writes the outputs again in the same cycle. The
 *    next saves ask that host alone, until the source leaves. The host then
 *    ends.
 * 3. Cut the compile's report: the next save lists.
 * 4. Fail the compile that a source joins: the next save asks the host at once.
 * 5. Let a source of a package without transforms join: its project is loaded
 *    once, and every save is one compile.
 * 6. Edit the entry's imports: one that no member answers lists before anything is
 *    written, so a joining source is written by its host alone
 *    (samchon/ttsc#2585). An import a member answers, one listed for already
 *    and a rule's document list nothing; a lost Program, an unknown path and an
 *    import that came back after an edit nobody read or named do
 *    (samchon/ttsc#2848).
 * 7. Edit the workspace manifest between the two plans of one cycle: the watch
 *    asks for another cycle, and for none without the edit
 *    (samchon/ttsc#2506).
 * 8. Certify an edit of a known source: the packages are not walked again. They
 *    are after a lost Program and an uncertified edit (samchon/ttsc#2716).
 * 9. Load plugins of the entry: the watch is told of its Go sources and those of
 *    the packages together, once for each change of the set.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and compiler lane run whole cycles over a real workspace; the compiler, the host and the plugin load are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Every start follows from the authored packages and the files each compile reports.
 * @evidence contracts/testing.md#distinguishing-cases A stable Program, a joined and a left source, a cut report, a failed compile, packages with and without a transform, and imports that are new, known, answered or builtin.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace; no compiler, host or plugin build starts.
 */
export async function test_watch_emit_without_own_transforms_loads_its_program_once(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "tsconfig.json": JSON.stringify({ compilerOptions: { outDir: "dist" } }),
      "src/index.ts": "export {};",
      "src/helper.ts": "export {};",
      "packages/engine/package.json": "{}",
      "packages/engine/tsconfig.json": "{}",
      "packages/engine/index.ts": "export {};",
      "packages/view/package.json": "{}",
      "packages/view/tsconfig.json": "{}",
      "packages/view/index.ts": "export {};",
      "bin/tsc": "",
      "bin/host": "",
    }),
  );
  const at = (...parts: string[]): string => path.join(root, ...parts);
  const entry = at("src", "index.ts");
  const helper = at("src", "helper.ts");
  const engine = at("packages", "engine", "index.ts");
  const view = at("packages", "view", "index.ts");
  const compiler = at("bin", "tsc");
  const transform: ITtscLoadedNativePlugin = {
    binary: at("bin", "host"),
    capabilities: { fileTransformProjects: true, residentBuild: true },
    config: { transform: "engine" },
    kind: "linked",
    name: "engine",
    source: at("plugin"),
    stage: "transform",
  };

  const log: string[] = [];
  let program: readonly string[] = [entry];
  let compile = { reports: true, status: 0 };
  let listStatus = 0;
  const manifest = at("pnpm-workspace.yaml");
  let listed: readonly string[] | undefined;
  let whileCompiling: (() => void) | undefined;
  let stale = 0;
  /** Whether the last compile found its own state of an earlier one. */
  let kept = false;
  /** Whether the package's host was told to end. */
  let ended = false;
  /** The Go sources the watch was told of, with the workspaces they come from. */
  const published: [sources: string[], workspaces: string[] | undefined][] = [];
  const workspace = (name: string) => ({ [at(name)]: { entries: [] } });
  const session = new ResidentCheckWatchSession(undefined, {
    node: () => process.execPath,
    plugins: function* ({ onWatchInputs, tsconfig, workspaceOwner }) {
      if (workspaceOwner !== true) {
        yield onWatchInputs?.([at("lint")], undefined, workspace("lint"));
        return { nativePlugins: [] } as unknown as ReturnType<
          typeof loadProjectPlugins
        >;
      }
      const directory = path.dirname(tsconfig!);
      log.push(`load ${path.basename(directory)}`);
      yield onWatchInputs?.([transform.source], undefined, workspace("plugin"));
      return {
        descriptorReadsDeclared: true,
        discoveryInputsComplete: true,
        hostInputHashes: {},
        hostInputRealpaths: {},
        hostInputs: [],
        project: { root: directory },
        workspace: {
          environment: () => undefined,
          link: () => transform.binary,
          plugins: path.basename(directory) === "engine" ? [transform] : [],
        },
      } as unknown as ReturnType<typeof loadProjectPlugins>;
    },
    resident: (options) => ({
      close: async () => {
        ended = true;
      },
      dispose: () => {
        ended = true;
      },
      request: async () => {
        const plan = JSON.parse(
          fs.readFileSync(options.env!.TTSC_LINKED_TRANSFORM_PROJECTS!, "utf8"),
        ) as { projects: { sources: string[] }[] };
        const sources = plan.projects.flatMap((project) => project.sources);
        log.push(
          `host ${sources.map((file) => path.basename(path.dirname(file))).join()}`,
        );
        return {
          diagnostics: [],
          programFiles: [...program],
          status: 0,
          stderr: "",
          stdout: "transformed\n",
          telemetry: {
            pid: 1,
            programLoads: 1,
            programUpdates: 0,
            reused: true,
          },
        };
      },
      waitForExit: async () => {},
    }),
    spawn: (binary, args) => {
      assert.equal(binary, compiler);
      const lists = args.includes("--listFilesOnly");
      log.push(lists ? "list" : "compile");
      if (!lists) {
        const state = args.find((arg) => arg.endsWith("emit.tsbuildinfo"))!;
        kept = fs.existsSync(state);
        fs.writeFileSync(state, "{}");
        whileCompiling?.();
      }
      const files = lists
        ? (listed ?? program)
        : compile.reports
          ? program
          : [];
      return {
        output: [],
        pid: 1,
        signal: null,
        status: lists ? listStatus : compile.status,
        stderr: "",
        stdout: files.map((file) => `${file}\n`).join(""),
      };
    },
  });
  const save = async (
    change: ResidentCheckWatchChange = { changed: [entry] },
    plugins?: RunBuildOptions["plugins"],
  ): Promise<{ log: string[]; stdout: string }> => {
    log.length = published.length = 0;
    const { stdout } = await session.run(
      {
        binary: compiler,
        cwd: root,
        emit: true,
        onProjectInputs: () => {},
        onStaleWatchInputs: () => {
          ++stale;
        },
        onWatchInputs: (sources, _identities, workspaces) => {
          published.push([
            sources.map((source) => path.basename(source)),
            workspaces &&
              Object.keys(workspaces).map((file) => path.basename(file)),
          ]);
        },
        plugins,
        quiet: true,
        tsconfig: at("tsconfig.json"),
      },
      change,
    );
    return { log: [...log], stdout };
  };
  const steps = async (change?: ResidentCheckWatchChange): Promise<string[]> =>
    (await save(change)).log;
  const certified = { changed: [entry], complete: true } as const;
  const edit = (
    text: string,
    change: ResidentCheckWatchChange = certified,
  ): Promise<string[]> => {
    fs.writeFileSync(entry, text, "utf8");
    return steps(change);
  };

  try {
    // 1. The compile's own report spares every later listing.
    assert.deepEqual(await steps(), ["list", "compile"]);
    assert.deepEqual(await steps(), ["compile"]);
    assert.equal(kept, true);

    // 2. A package with a transform joins and leaves.
    program = [engine, entry];
    const joined = await save();
    assert.deepEqual(joined.log, ["compile", "load engine", "host engine"]);
    assert.equal(joined.stdout, "transformed\n");
    assert.deepEqual(await steps(), ["host engine"]);
    program = [entry];
    assert.deepEqual(await steps(), ["host engine"]);
    assert.equal(ended, false);
    assert.deepEqual(await steps(), ["compile"]);
    assert.equal(kept, false, "the host wrote the outputs since");
    assert.equal(ended, true, "nobody needs the host's Program any more");

    // 3. An unproved list stands for nothing.
    compile = { reports: false, status: 1 };
    assert.deepEqual(await steps(), ["compile"]);
    compile = { reports: true, status: 0 };
    assert.deepEqual(await steps(), ["list", "compile"]);

    // 4. The failed compile wrote nothing to replace.
    program = [engine, entry];
    compile = { reports: true, status: 1 };
    assert.deepEqual(await steps(), ["compile"]);
    compile = { reports: true, status: 0 };
    assert.deepEqual(await steps(), ["load engine", "host engine"]);
    program = [entry];
    await save();

    // 5. A package without transforms needs none.
    program = [view, entry];
    assert.deepEqual(await steps(), ["compile", "load view"]);
    assert.deepEqual(await steps(), ["compile"]);

    // 6. An import tells before the compile writes.
    program = [entry, helper];
    assert.deepEqual(await steps(), ["compile"]);
    assert.deepEqual(await edit('import "./helper";'), ["compile"]);
    program = [engine, entry, helper];
    const uncertified = { changed: [entry] };
    assert.deepEqual(await edit('import "../packages/engine";', uncertified), [
      "list",
      "load engine",
      "host engine",
    ]);
    program = [entry, helper];
    assert.deepEqual(await edit("export {};", uncertified), ["host engine"]);
    for (const text of [
      'import "./absent";',
      'export * from "absent";',
      '/// <reference path="./absent.ts" />',
    ]) {
      assert.deepEqual(await edit(text), ["list", "compile"], text);
      assert.deepEqual(await edit(`${text}\n`), ["compile"], text);
    }
    assert.deepEqual(await edit('import "node:fs";'), ["compile"]);
    const listing = ["list", "compile"];
    const document = at("rules.md");
    assert.deepEqual(await steps({ invalidate: true }), listing);
    assert.deepEqual(await steps({ changed: [document] }), listing);
    assert.deepEqual(
      await steps({ changed: [document], external: [document] }),
      ["compile"],
    );
    // What the entry imported before a host took its edits is no longer known.
    assert.deepEqual(await edit('import "absent";'), listing);
    // Nor is one that left in an edit the listing after a cut report took.
    compile = { reports: false, status: 1 };
    assert.deepEqual(await steps(certified), ["compile"]);
    compile = { reports: true, status: 0 };
    assert.deepEqual(await edit("export {};"), listing);
    assert.deepEqual(await edit('import "absent";'), listing);
    // Nor one whose listing failed.
    listStatus = 1;
    await assert.rejects(
      edit('import "./absent";'),
      /before its list of files was whole/,
    );
    listStatus = 0;
    assert.deepEqual(await steps(certified), listing);
    // Nor one of a source that left, was edited outside and returned.
    const editHelper = (text: string): Promise<string[]> => {
      fs.writeFileSync(helper, text, "utf8");
      return steps({ changed: [helper], complete: true });
    };
    assert.deepEqual(await editHelper('import "./absent";'), listing);
    program = [entry];
    assert.deepEqual(await steps(certified), ["compile"]);
    assert.deepEqual(await editHelper("export {};"), listing);
    program = [entry, helper];
    assert.deepEqual(await steps(certified), ["compile"]);
    assert.deepEqual(await editHelper('import "./absent";'), listing);
    // Nor one of a source whose edit the change may not have named.
    for (const change of [{ invalidate: true }, uncertified]) {
      fs.writeFileSync(helper, "export {};", "utf8");
      assert.deepEqual(await steps(change), listing);
      assert.deepEqual(await editHelper('import "./absent";'), listing);
      assert.deepEqual(await editHelper('import "./absent";\n'), ["compile"]);
    }
    // Nor one of the entry once a host took its edits.
    program = [engine, entry, helper];
    assert.deepEqual(await steps(), ["list", "load engine", "host engine"]);
    program = [entry, helper];
    assert.deepEqual(await steps(), ["host engine"]);
    assert.deepEqual(await steps(certified), listing);

    // 7. A new session's compile finds the source its listing missed, so the
    // plan runs twice and reads the workspace before and after the compile.
    for (const edited of [undefined, "# edited\n"]) {
      program = [engine, entry];
      listed = [entry];
      whileCompiling = () => {
        if (edited !== undefined) fs.appendFileSync(manifest, edited);
      };
      stale = 0;
      assert.deepEqual(await steps({ changed: [entry], reload: true }), [
        "list",
        "compile",
        "load engine",
        "host engine",
      ]);
      assert.equal(stale, edited === undefined ? 0 : 1, `edit: ${edited}`);
    }

    // 8. A config that leaves or returns unreported tells whether the owners
    // were decided again.
    whileCompiling = listed = undefined;
    const config = at("packages", "engine", "tsconfig.json");
    fs.rmSync(config);
    assert.deepEqual(await steps(certified), ["host engine"]);
    assert.deepEqual(await steps({ ...certified, invalidate: true }), listing);
    fs.writeFileSync(config, "{}");
    assert.deepEqual(await steps(certified), ["compile"]);
    assert.deepEqual(await steps(), ["load engine", "host engine"]);

    // 9. The entry's own sources stay beside those of the packages.
    const own: (typeof published)[number] = [["lint"], ["lint"]];
    const joint: typeof own = [
      ["lint", "plugin"],
      ["lint", "plugin"],
    ];
    for (const [step, files, expected] of [
      ["a joined package", [engine, entry], [own, joint]],
      ["the same package", [engine, entry], []],
      ["the host's last emit", [entry], []],
      ["a left package", [entry], [own]],
      ["none any more", [entry], []],
    ] satisfies [string, string[], typeof published][]) {
      program = files;
      await save({ changed: [entry], reload: step === "a joined package" }, [
        { transform: "lint" },
      ]);
      assert.deepEqual(published, expected, step);
    }
  } finally {
    await session.close();
  }
}
