import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { WatchInputPublication } from "../../../../packages/ttsc/src/compiler/internal/build/WatchInputPublication";
import { WorkspaceTransformPlan } from "../../../../packages/ttsc/src/compiler/internal/build/WorkspaceTransformPlan";
import { readProjectConfig } from "../../../../packages/ttsc/src/compiler/internal/project/readProjectConfig";
import type { ITtscLoadedNativePlugin } from "../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import type { TtscBuildResult } from "../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../utils/src/TestProject";

interface Plan {
  entries: number[];
  projects: { sources: string[]; tsconfig: string }[];
  unowned: string[];
}

/**
 * A real workspace of an entry and the packages `engine` and `view`, whose
 * watched emits run through the production planner.
 *
 * The host, the one-shot build and the listing are supplied and counted. The
 * host applies the driver's own rule to the plan file it reads: nothing is
 * written for a plan that names not every source.
 */
export function authorWorkspacePlans() {
  /** A config whose transforms carry these labels. */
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
  const library = at("node_modules", "lib.d.ts");
  /** An input that the host reports and nothing on the disk answers. */
  const schema = at("packages", "engine", "schema.json");
  /** The entry's own transform. */
  const linked: ITtscLoadedNativePlugin = {
    binary: process.execPath,
    capabilities: { fileTransformProjects: true, residentBuild: true },
    config: { transform: "chain", label: "app" },
    kind: "linked",
    source: at("plugin"),
    stage: "transform",
  };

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

  /** One watch over its own selection. */
  const open = (compilers: ITtscLoadedNativePlugin[], tsconfig?: string) => {
    const execution = BuildExecution.resolveExecutionContext({
      binary: process.execPath,
      cwd: root,
      plugins: false,
      ...(tsconfig === undefined ? {} : { tsconfig }),
    });
    const state = {
      /** The host answers nothing. */
      broken: false,
      /** A check names the files of the Program before the emit. */
      checked: false,
      /** The watch refuses to register sources. */
      closed: false,
      edited: undefined as readonly string[] | undefined,
      /** No private place holds a plan file. */
      homeless: false,
      program: [entry, engine, library],
      /** The config of a package is refused. */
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
      /** What the last emit asked, built, listed and loaded. */
      calls,
      /** What the last emit handed to the watch as its inputs. */
      inputs: () => inputs,
      /** The transforms that wrote last, in order. */
      labels: () => labels,
      /** The plan files of the last emit. */
      names,
      /** Emit once. */
      save,
      state,
      /** The chain of each source that the last emit wrote. */
      written: () => written,
    };
  };
  return {
    at,
    config,
    engine,
    entry,
    helper: at("packages", "engine", "src", "helper.ts"),
    library,
    linked,
    /** The owner of each file, as `written` spells them. */
    named: (
      ...files: [file: string, owner: string][]
    ): Record<string, string> =>
      Object.fromEntries(
        files.map(([file, owner]) => [path.relative(root, file), owner]),
      ),
    open,
    root,
    schema,
    view: at("packages", "view", "src", "index.ts"),
  };
}
