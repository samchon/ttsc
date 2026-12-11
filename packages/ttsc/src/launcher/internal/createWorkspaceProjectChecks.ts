import path from "node:path";

import { CompilerDiagnosticReports } from "../../compiler/internal/build/CompilerDiagnosticReports";
import type { RunBuildOptions } from "../../compiler/internal/build/RunBuildOptions";
import { runBuild } from "../../compiler/internal/build/runBuild";
import { resolvePhysicalProjectPath } from "../../compiler/internal/project/resolvePhysicalProjectPath";
import type { TtscBuildResult } from "../../structures/internal/TtscBuildResult";

/**
 * Create the delegated project check operation for one CLI build cycle. Each
 * reached physical config is checked once using the project's ordinary plugin
 * discovery and compiler options. Newly reached projects join the same queue.
 * Claiming a config's physical identity before checking it terminates cycles. A
 * reported default config prevents a cycle back to the selected project. The
 * check still receives the first reported spelling so a workspace alias
 * supplies the logical config. Diagnostics use the physical project directory
 * and suppress equivalent TypeScript reports from later checks. A config whose
 * resolved path cannot be represented reports one error in queue order.
 *
 * `check` runs one delegated config and forwards the configs it reaches to the
 * given hook. The default is an ordinary one-shot check; a watch supplies one
 * that reuses a project's result until that project's inputs change.
 *
 * @evidence contracts/common.md#principled-implementation Native checks report reached projects. Each representable delegated config goes through the established check pipeline with emission disabled and no consumer compiler-option overlay. A path resolution failure affects its own queue entry.
 * @evidence contracts/common.md#clear-and-simple-design A per-cycle closure shares visited identities between transitively reached checks without involving runtime or bundler entry points.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Independent plugin discovery selects each project's contributor build. No consumer plugin binary is assumed to implement another project's rules.
 * @evidence contracts/common.md#meaningful-documentation The comment identifies selection, lifetime and cycle handling, including which compiler options apply.
 * @evidence contracts/portability.md#os-neutral-implementation Native realpaths and path.dirname anchor each check, while runBuild owns argv and native process spawning.
 * @evidence contracts/performance.md#efficient-algorithms One physical lookup per reported spelling shares the visit with its aliases. One diagnostic collector per batch indexes reports before appending output. The queue lists no unrelated packages and starts no compiler-discovery call.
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
  return (consumer, configs, owner, consumerReport) => {
    const queue = beginWorkspaceQueue(visited, consumer, configs, owner);
    const enqueue = createWorkspaceEnqueuer(visited, queue);
    const result = emptyWorkspaceResult();
    const reports = new CompilerDiagnosticReports();
    if (consumerReport !== undefined && queue.length !== 0)
      reports.keepNew(consumerReport.result, consumerReport.cwd);
    for (const item of queue) {
      const { config } = item;
      if ("error" in item) {
        appendWorkspaceError(result, config, item.error);
        continue;
      }
      let checked: TtscBuildResult;
      try {
        checked = check(config, enqueue);
      } catch (error) {
        appendWorkspaceError(result, config, error);
        continue;
      }
      appendWorkspaceChecked(
        result,
        config,
        reports.keepNew(checked, item.diagnosticRoot),
      );
    }
    return result;
  };
}

/**
 * Asynchronous companion to {@link createWorkspaceProjectChecks} sharing the
 * same cycle-claiming queue, error handling and output formatting.
 *
 * @evidence contracts/common.md#principled-implementation Uses the same physical-path claiming, breadth-first delegation queue and config-header formatting as the synchronous lane.
 * @evidence contracts/common.md#clear-and-simple-design Shares queue initialization, enqueuing and result aggregation helpers with `createWorkspaceProjectChecks`.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Every reached config is claimed once before checking; thrown checks produce status 2 and a `ttsc: <config>: <message>` stderr line, while `shouldStop` cleanly halts queued checks and suppresses shutdown error formatting when the watch is closing.
 * @evidence contracts/common.md#meaningful-documentation Native prose identifies the shared queue contract.
 * @evidence contracts/portability.md#os-neutral-implementation Both lanes use the same native physical config resolver for claiming and diagnostic directory selection.
 * @evidence contracts/performance.md#efficient-algorithms Visits each reached physical config once without blocking the event loop between async delegated checks.
 * @evidence contracts/performance.md#reuse-equivalent-work Repeated delegated paths share one check per cycle; cross-cycle reuse belongs to the supplied async check.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Retains only the cycle-local visited set, queue and merged result.
 */
export namespace createWorkspaceProjectChecks {
  /**
   * Create an asynchronous delegated project check hook sharing the same
   * cycle-claiming queue, breadth-first delegation order and error formatting
   * as {@link createWorkspaceProjectChecks}.
   *
   * @param check Runs one delegated config and enqueues configs it reaches.
   * @param shouldStop Optional shutdown predicate checked before and after each
   *   delegated config so closing a watch stops remaining queued configs
   *   cleanly without starting new work or appending shutdown stderr.
   * @returns An asynchronous delegated check hook for one watch cycle.
   */
  export function async(
    check: (
      config: string,
      enqueue: NonNullable<RunBuildOptions["checkWorkspaceProjects"]>,
    ) => Promise<TtscBuildResult>,
    shouldStop?: () => boolean,
  ): NonNullable<RunBuildOptions["checkWorkspaceProjectsAsync"]> {
    const visited = new Set<string>();
    return async (consumer, configs, owner, consumerReport) => {
      if (shouldStop?.()) return emptyWorkspaceResult();
      const queue = beginWorkspaceQueue(visited, consumer, configs, owner);
      const enqueue = createWorkspaceEnqueuer(visited, queue);
      const result = emptyWorkspaceResult();
      const reports = new CompilerDiagnosticReports();
      if (consumerReport !== undefined && queue.length !== 0)
        reports.keepNew(consumerReport.result, consumerReport.cwd);
      for (const item of queue) {
        if (shouldStop?.()) break;
        const { config } = item;
        if ("error" in item) {
          appendWorkspaceError(result, config, item.error);
          continue;
        }
        let checked: TtscBuildResult;
        try {
          checked = await check(config, enqueue);
        } catch (error) {
          if (shouldStop?.()) break;
          appendWorkspaceError(result, config, error);
          continue;
        }
        if (shouldStop?.()) break;
        appendWorkspaceChecked(
          result,
          config,
          reports.keepNew(checked, item.diagnosticRoot),
        );
      }
      return result;
    };
  }
}

function emptyWorkspaceResult(): TtscBuildResult {
  return {
    diagnostics: [],
    status: 0,
    stderr: "",
    stdout: "",
  };
}

type WorkspaceCheck =
  | { config: string; diagnosticRoot: string }
  | { config: string; error: unknown };

function beginWorkspaceQueue(
  visited: Set<string>,
  consumer: string,
  configs: readonly string[],
  owner: string | undefined,
): WorkspaceCheck[] {
  visited.add(resolvePhysicalProjectPath(consumer, "selected config"));
  visited.add(consumer);
  if (owner !== undefined && !visited.has(owner)) {
    visited.add(owner);
    try {
      visited.add(resolvePhysicalProjectPath(owner, "selected config"));
    } catch {
      // The default config is a cycle boundary. Its spelling is still
      // claimed when its physical path cannot cross the config protocol.
    }
  }
  const queue: WorkspaceCheck[] = [];
  enqueueWorkspaceConfigs(visited, queue, configs);
  return queue;
}

function createWorkspaceEnqueuer(
  visited: Set<string>,
  queue: WorkspaceCheck[],
): NonNullable<RunBuildOptions["checkWorkspaceProjects"]> {
  return (_, discovered) => {
    enqueueWorkspaceConfigs(visited, queue, discovered);
    return emptyWorkspaceResult();
  };
}

function enqueueWorkspaceConfigs(
  visited: Set<string>,
  queue: WorkspaceCheck[],
  configs: readonly string[],
): void {
  for (const config of configs) {
    if (visited.has(config)) continue;
    visited.add(config);
    try {
      const physical = resolvePhysicalProjectPath(config, "selected config");
      if (physical !== config && visited.has(physical)) continue;
      visited.add(physical);
      queue.push({ config, diagnosticRoot: path.dirname(physical) });
    } catch (error) {
      queue.push({ config, error });
    }
  }
}

function appendWorkspaceError(
  result: TtscBuildResult,
  config: string,
  error: unknown,
): void {
  result.status ||= 2;
  result.stderr += `ttsc: ${config}: ${error instanceof Error ? error.message : String(error)}\n`;
}

function appendWorkspaceChecked(
  result: TtscBuildResult,
  config: string,
  checked: TtscBuildResult,
): void {
  for (const diagnostic of checked.diagnostics)
    result.diagnostics.push(diagnostic);
  result.status ||= checked.status;
  if (checked.stderr) result.stderr += `ttsc: ${config}\n${checked.stderr}`;
  if (checked.stdout) result.stdout += `ttsc: ${config}\n${checked.stdout}`;
}
