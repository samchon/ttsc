import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { ResidentCheckWatchSession } from "../../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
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
 *    next saves ask that host alone, until the source leaves.
 * 3. Cut the compile's report: the next save lists.
 * 4. Fail the compile that a source joins: the next save asks the host at once.
 * 5. Let a source of a package without transforms join: its project is loaded
 *    once, and every save is one compile.
 * 6. Edit the workspace manifest between the two plans of one cycle: the watch asks
 *    for another cycle, and for none without the edit (samchon/ttsc#2506).
 *
 * @evidence contracts/testing.md#behavioral-verification The production session, plan and compiler lane run whole cycles over a real workspace; the compiler, the host and the plugin load are supplied and recorded.
 * @evidence contracts/testing.md#independent-expectations Every start follows from the authored packages and the files each compile reports.
 * @evidence contracts/testing.md#distinguishing-cases A stable Program, a joined and a left source, a cut report, a failed compile, and packages with and without a transform.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns its temporary workspace; no compiler, host or plugin build starts.
 */
export async function test_watch_emit_without_own_transforms_loads_its_program_once(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "tsconfig.json": JSON.stringify({ compilerOptions: { outDir: "dist" } }),
      "src/index.ts": "export {};",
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
  const manifest = at("pnpm-workspace.yaml");
  let listed: readonly string[] | undefined;
  let whileCompiling: (() => void) | undefined;
  let stale = 0;
  const session = new ResidentCheckWatchSession(undefined, {
    node: () => process.execPath,
    plugins: function* ({ tsconfig, workspaceOwner }) {
      if (workspaceOwner !== true)
        return { nativePlugins: [] } as unknown as ReturnType<
          typeof loadProjectPlugins
        >;
      const directory = path.dirname(tsconfig!);
      log.push(`load ${path.basename(directory)}`);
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
      close: async () => {},
      dispose: () => {},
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
      if (!lists) whileCompiling?.();
      const files = lists
        ? (listed ?? program)
        : compile.reports
          ? program
          : [];
      return {
        output: [],
        pid: 1,
        signal: null,
        status: lists ? 0 : compile.status,
        stderr: "",
        stdout: files.map((file) => `${file}\n`).join(""),
      };
    },
  });
  const save = async (
    reload = false,
  ): Promise<{ log: string[]; stdout: string }> => {
    log.length = 0;
    const { stdout } = await session.run(
      {
        binary: compiler,
        cwd: root,
        emit: true,
        onProjectInputs: () => {},
        onStaleWatchInputs: () => {
          ++stale;
        },
        onWatchInputs: () => {},
        quiet: true,
        tsconfig: at("tsconfig.json"),
      },
      { changed: [entry], reload },
    );
    return { log: [...log], stdout };
  };
  const steps = async (): Promise<string[]> => (await save()).log;

  try {
    // 1. The compile's own report spares every later listing.
    assert.deepEqual(await steps(), ["list", "compile"]);
    assert.deepEqual(await steps(), ["compile"]);

    // 2. A package with a transform joins and leaves.
    program = [engine, entry];
    const joined = await save();
    assert.deepEqual(joined.log, ["compile", "load engine", "host engine"]);
    assert.equal(joined.stdout, "transformed\n");
    assert.deepEqual(await steps(), ["host engine"]);
    program = [entry];
    assert.deepEqual(await steps(), ["host engine"]);
    assert.deepEqual(await steps(), ["compile"]);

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

    // 6. A new session's compile finds the source its listing missed, so the
    // plan runs twice and reads the workspace before and after the compile.
    for (const edit of [undefined, "# edited\n"]) {
      program = [engine, entry];
      listed = [entry];
      whileCompiling = () => {
        if (edit !== undefined) fs.appendFileSync(manifest, edit);
      };
      stale = 0;
      assert.deepEqual((await save(true)).log, [
        "list",
        "compile",
        "load engine",
        "host engine",
      ]);
      assert.equal(stale, edit === undefined ? 0 : 1, `edit: ${edit}`);
    }
  } finally {
    await session.close();
  }
}
