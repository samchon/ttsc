import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckWatchChange } from "../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { ResidentCheckWatchSession } from "../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { loadProjectPlugins } from "../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Create a workspace whose root project has no transforms of its own, and one
 * emitting watch session over it.
 *
 * Its package `engine` has a transform, whose host the test supplies, and
 * `view` has none. The compiler reports the files the test names. Each save
 * answers the steps it took, in order: `list` and `compile` are runs of the
 * compiler, `load` prepares a package, and `host` is one request to its host.
 */
export function authorWorkspaceEmits() {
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

  /** What the test authors before a save. */
  const state = {
    compile: { reports: true, status: 0 },
    /** Whether the compile prints its file count after the paths. */
    counted: false,
    /** Runs in a package load that then fails, and names what it read. */
    failingLoad: undefined as (() => readonly string[]) | undefined,
    /** What a listing names instead of the Program's files. */
    listed: undefined as readonly string[] | undefined,
    listStatus: 0,
    program: [entry] as readonly string[],
    whileCompiling: undefined as (() => void) | undefined,
  };
  /** What the session did. */
  const seen = {
    /** Whether the package's host was told to end. */
    ended: false,
    /** Whether the last compile found its own state of an earlier one. */
    kept: false,
    /** The Go sources the watch was told of in the last save. */
    published: [] as [sources: string[], workspaces: string[] | undefined][],
    /** How often the watch was asked for another cycle. */
    stale: 0,
  };
  const log: string[] = [];
  const workspace = (name: string) => ({ [at(name)]: { entries: [] } });
  const session = new ResidentCheckWatchSession(undefined, {
    node: () => process.execPath,
    plugins: function* ({
      onDescriptorInputs,
      onWatchInputs,
      tsconfig,
      workspaceOwner,
    }) {
      if (workspaceOwner !== true) {
        yield onWatchInputs?.([at("lint")], undefined, workspace("lint"));
        return { nativePlugins: [] } as unknown as ReturnType<
          typeof loadProjectPlugins
        >;
      }
      const directory = path.dirname(tsconfig!);
      log.push(`load ${path.basename(directory)}`);
      if (state.failingLoad !== undefined) {
        yield onDescriptorInputs?.(state.failingLoad(), 0);
        throw new Error("the package does not load");
      }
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
        seen.ended = true;
      },
      dispose: () => {
        seen.ended = true;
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
          programFiles: [...state.program],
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
        const buildInfo = args.find((arg) => arg.endsWith("emit.tsbuildinfo"))!;
        seen.kept = fs.existsSync(buildInfo);
        fs.writeFileSync(buildInfo, "{}");
        state.whileCompiling?.();
      }
      const files = lists
        ? (state.listed ?? state.program)
        : state.compile.reports
          ? state.program
          : [];
      return {
        output: [],
        pid: 1,
        signal: null,
        status: lists ? state.listStatus : state.compile.status,
        stderr: "",
        stdout:
          files.map((file) => `${file}\n`).join("") +
          (!lists && state.counted ? `Files: ${files.length}\n` : ""),
      };
    },
  });

  /** Run one cycle and answer its steps and output. */
  const save = async (
    change: ResidentCheckWatchChange = { changed: [entry] },
    plugins?: RunBuildOptions["plugins"],
  ): Promise<{ steps: string[]; stdout: string }> => {
    log.length = seen.published.length = 0;
    const { stdout } = await session.run(
      {
        binary: compiler,
        cwd: root,
        emit: true,
        onProjectInputs: () => {},
        onStaleWatchInputs: () => {
          ++seen.stale;
        },
        onWatchInputs: (sources, _identities, workspaces) => {
          seen.published.push([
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
    return { steps: [...log], stdout };
  };
  /** The change of a watch that vouches for having named every edit. */
  const certified: ResidentCheckWatchChange = {
    changed: [entry],
    complete: true,
  };
  return {
    at,
    certified,
    close: () => session.close(),
    /** Write the entry and run one cycle, certified unless said otherwise. */
    edit: async (
      text: string,
      change: ResidentCheckWatchChange = certified,
    ): Promise<string[]> => {
      fs.writeFileSync(entry, text, "utf8");
      return (await save(change)).steps;
    },
    engine: at("packages", "engine", "index.ts"),
    entry,
    helper: at("src", "helper.ts"),
    save,
    seen,
    state,
    steps: async (change?: ResidentCheckWatchChange): Promise<string[]> =>
      (await save(change)).steps,
    view: at("packages", "view", "index.ts"),
  };
}
