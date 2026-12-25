import assert from "node:assert/strict";
import path from "node:path";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { runBuild } from "../../../../../packages/ttsc/src/compiler/internal/build/runBuild";
import { MemoizedProjectBuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/MemoizedProjectBuild";
import { OwnedProjectSource } from "../../../../../packages/ttsc/src/launcher/internal/runtime/OwnedProjectSource";
import { dependencyBuildRejection } from "../../../../../packages/ttsc/src/launcher/internal/runtime/dependencyBuildRejection";
import type { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies plugins of a dependency that cannot be loaded are loaded once, and
 * their error reaches every file of the project.
 *
 * A plugin load can end after ten minutes of waiting for another build. The
 * failure looked like a project without output, so the file was compiled alone
 * and waited ten minutes more (samchon/ttsc#2905).
 *
 * 1. Refuse the plugins of a dependency, load two of its files, and require one
 *    plugin load, no build of a single file, and one error with the reason.
 * 2. Let the same project compile nothing, and require a build of each file alone.
 *
 * @evidence contracts/testing.md#behavioral-verification The production build, its rejection rule, the memo and the serving order run together over a real project; only the plugin load and the compiler are supplied.
 * @evidence contracts/testing.md#independent-expectations One load follows from the wait the second one cost in typia run 51536902510. The error text is authored.
 * @evidence contracts/testing.md#distinguishing-cases A refused load beside a build that ran and wrote nothing, each for two files of one project.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned project; no program starts.
 */
export function test_failed_plugin_load_of_a_dependency_is_not_repeated_per_file(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-plugin-load-"),
  );
  const at = (...parts: string[]): string => path.join(root, ...parts);
  TestProject.writeFiles(root, {
    tsc: "",
    "tsconfig.json": '{"include":["src"]}',
    "src/a.ts": "export {};\n",
    "src/b.ts": "export {};\n",
  });
  const tsconfig = at("tsconfig.json");

  class EmptyProjectEmitError extends Error {}

  /** Load both files of the project under one answer of its plugin load. */
  const load = (refusal: Error | undefined) => {
    let loads = 0;
    const options: RunBuildOptions = {
      binary: at("tsc"),
      cwd: root,
      edges: {
        node: () => process.execPath,
        plugins: function* () {
          ++loads;
          if (refusal !== undefined) throw refusal;
          return { nativePlugins: [] } as unknown as ReturnType<
            typeof loadProjectPlugins
          >;
        },
        resident: () => assert.fail("a one-shot build keeps no host"),
        spawn: () => ({
          output: [],
          pid: 7,
          signal: null,
          status: 0,
          stderr: "",
          stdout: "",
        }),
      },
      emit: true,
      outDir: at("out"),
      plugins: [{ transform: "compile" }],
      quiet: true,
      skipDiagnosticsCheck: true,
      tsconfig,
    };
    const projects = new MemoizedProjectBuild<string>();
    const roots: string[] = [];
    const answers = ["a.ts", "b.ts"].map((name) => {
      try {
        return OwnedProjectSource.serve<string, string>(at("src", name), {
          owningTsconfig: () => tsconfig,
          ensureProjectBuilt: (config) =>
            projects.run(config, () => {
              const rejection = dependencyBuildRejection(
                config,
                runBuild(options),
              );
              throw rejection ?? new EmptyProjectEmitError();
            }),
          isEmptyProjectEmitError: (error) =>
            error instanceof EmptyProjectEmitError,
          serve: (built, real) => (built === real ? "served" : null),
          ensureRootBuilt: (_config, real) => {
            roots.push(name);
            runBuild(options);
            return real;
          },
        });
      } catch (error) {
        return error;
      }
    });
    return { answers, loads, roots };
  };

  // 1. The refusal is final for the project.
  const refused = load(new Error("timed out waiting for the plugin"));
  assert.deepEqual([refused.loads, refused.roots], [1, []]);
  const [error] = refused.answers;
  assert.ok(error instanceof Error);
  assert.equal(
    error.message,
    `ttsx: dependency could not load its plugins for ${tsconfig}\ntimed out waiting for the plugin\n`,
  );
  assert.equal(refused.answers[1], error);

  // 2. A project that compiled nothing leaves its files to their own builds.
  const empty = load(undefined);
  assert.deepEqual(empty, {
    answers: ["served", "served"],
    loads: 3,
    roots: ["a.ts", "b.ts"],
  });
}
