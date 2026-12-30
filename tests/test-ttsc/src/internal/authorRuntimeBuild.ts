import assert from "node:assert/strict";
import path from "node:path";

import { BuildExecution } from "../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import type { RunBuildOptions } from "../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { RuntimeBuildInputs } from "../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildInputs";
import type { ITtscLoadedNativePlugin } from "../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../utils/src/TestProject";
import { AuthoredCompiler } from "./AuthoredCompiler";

type Execution = ReturnType<typeof BuildExecution.resolveExecutionContext>;
type Proof = ReturnType<typeof RuntimeBuildInputs.create>;

/** What {@link authorRuntimeBuild} gives a case. */
export interface IAuthoredRuntimeBuild {
  root: string;
  compiler: AuthoredCompiler;
  /** The absolute path of a name below the root. */
  at: (name: string) => string;
  resolve: (options?: RunBuildOptions) => Execution;
  /** The execution of the unchanged request. */
  selected: Execution;
  /** The proof owner of the request with these changes, if it has one. */
  create: (options?: RunBuildOptions, execution?: Partial<Execution>) => Proof;
  nameOf: (proof: Proof) => string | undefined;
  /** One native host that a plugin load selected. */
  host: (
    stage: "check" | "transform",
    capabilities: Record<string, unknown>,
  ) => Partial<Execution>;
}

/**
 * A project with an authored compiler, and the requests a runtime makes for it.
 * The unchanged request can be proven, so a case changes the one part that it
 * judges.
 */
export function authorRuntimeBuild(
  files: Record<string, string> = {},
): IAuthoredRuntimeBuild {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": '{"private":true}',
      "tsconfig.json": '{"compilerOptions":{},"include":["src"]}',
      "src/main.ts": "export const value = 1;\n",
      ...files,
    }),
  );
  const compiler = new AuthoredCompiler(root);
  const at = (name: string): string => path.join(root, ...name.split("/"));
  const resolve = (options: RunBuildOptions = {}): Execution =>
    compiler.run(() =>
      BuildExecution.resolveExecutionContext({
        cwd: root,
        env: { TTSC_TSGO_BINARY: undefined },
        plugins: false,
        ...options,
      }),
    );
  const selected = resolve();
  assert.equal(selected.tsgo.binary, compiler.binary);
  const request: RunBuildOptions = {
    emit: true,
    env: { E2E_INPUT: "on" },
    forceEmitProvenance: true,
    isolateOutputsTo: at("private/first"),
    runtimeCacheDir: at("cache/runtime-builds"),
  };
  const create = (
    options: RunBuildOptions = {},
    execution: Partial<Execution> = {},
  ): Proof =>
    compiler.run(() =>
      RuntimeBuildInputs.create(
        { ...request, ...options },
        { ...selected, ...execution },
      ),
    );
  const nameOf = (proof: Proof): string | undefined =>
    compiler.run(() => proof!.identity());
  const host = (
    stage: "check" | "transform",
    capabilities: Record<string, unknown>,
  ): Partial<Execution> => ({
    nativePlugins: [
      {
        binary: at("package.json"),
        capabilities,
        config: {},
        kind: "executable",
        name: "host",
        source: root,
        stage,
      } as unknown as ITtscLoadedNativePlugin,
    ],
  });
  return { root, compiler, at, resolve, selected, create, nameOf, host };
}
