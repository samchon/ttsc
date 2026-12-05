import fs from "node:fs";
import path from "node:path";

import type { RunBuildOptions } from "../../compiler/internal/build/RunBuildOptions";
import { runBuild } from "../../compiler/internal/build/runBuild";
import type { TtscBuildResult } from "../../structures/internal/TtscBuildResult";

/**
 * Create the delegated project check operation for one CLI build cycle. Each
 * reached physical config is checked once using the project's ordinary plugin
 * discovery and compiler options. Newly reached projects join the same queue.
 * Claiming each config before checking it terminates cycles.
 *
 * `check` runs one delegated config and forwards the configs it reaches to the
 * given hook. The default is an ordinary one-shot check; a watch supplies one
 * that reuses a project's result until that project's inputs change.
 *
 * @evidence contracts/common.md#principled-implementation Native checks report reached projects. Each delegated config goes through the established check pipeline with emission disabled and no consumer compiler-option overlay.
 * @evidence contracts/common.md#clear-and-simple-design A per-cycle closure shares visited identities between transitively reached checks without involving runtime or bundler entry points.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Independent plugin discovery selects each project's contributor build. No consumer plugin binary is assumed to implement another project's rules.
 * @evidence contracts/common.md#meaningful-documentation The comment identifies selection, lifetime and cycle handling, including which compiler options apply.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpaths and path.dirname anchor each check, while runBuild owns argv and native process spawning.
 * @evidence contracts/performance.md#efficient-algorithms The reached configs are visited once and indexed by physical path. The implementation neither lists unrelated workspace packages nor starts an independent compiler-discovery call. Checks build each reached project with its own options and may share the source-plugin cache.
 * @evidence contracts/performance.md#reuse-equivalent-work Repeated delegated paths share one check inside this invocation. The default check reuses nothing across invocations; reuse across watch cycles belongs to the check a watch supplies, which proves it from its own project watch.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The cycle owns its visited set and output records. Compilers and source-plugin caches retain their established lifetimes; the closure acquires no background task.
 */
export function createWorkspaceProjectChecks(
  {
    cacheDir,
    checkers,
    singleThreaded,
  }: Pick<RunBuildOptions, "cacheDir" | "checkers" | "singleThreaded">,
  check: (
    config: string,
    enqueue: NonNullable<RunBuildOptions["checkWorkspaceProjects"]>,
  ) => TtscBuildResult = (config, enqueue) =>
    runBuild({
      cacheDir,
      checkers,
      checkWorkspaceProjects: enqueue,
      cwd: path.dirname(config),
      emit: false,
      quiet: true,
      singleThreaded,
      tsconfig: config,
    }),
): NonNullable<RunBuildOptions["checkWorkspaceProjects"]> {
  const visited = new Set<string>();
  const checkWorkspaceProjects: NonNullable<
    RunBuildOptions["checkWorkspaceProjects"]
  > = (consumer, configs, owner) => {
    visited.add(
      path.join(
        fs.realpathSync.native(path.dirname(consumer)),
        path.basename(consumer),
      ),
    );
    if (owner !== undefined) visited.add(owner);
    const result: TtscBuildResult = {
      diagnostics: [],
      status: 0,
      stderr: "",
      stdout: "",
    };
    const queue: string[] = [];
    const enqueue: NonNullable<RunBuildOptions["checkWorkspaceProjects"]> = (
      _,
      discovered,
    ) => {
      for (const config of discovered) {
        if (visited.has(config)) continue;
        visited.add(config);
        queue.push(config);
      }
      return { diagnostics: [], status: 0, stderr: "", stdout: "" };
    };
    enqueue(consumer, configs);
    for (const config of queue) {
      let checked: TtscBuildResult;
      try {
        checked = check(config, enqueue);
      } catch (error) {
        result.status ||= 2;
        result.stderr += `ttsc: ${config}: ${error instanceof Error ? error.message : String(error)}\n`;
        continue;
      }
      for (const diagnostic of checked.diagnostics)
        result.diagnostics.push(diagnostic);
      result.status ||= checked.status;
      if (checked.stderr) result.stderr += `ttsc: ${config}\n${checked.stderr}`;
      if (checked.stdout) result.stdout += `ttsc: ${config}\n${checked.stdout}`;
    }
    return result;
  };
  return checkWorkspaceProjects;
}
