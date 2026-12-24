import type { TtscBuildResult } from "../../../structures/internal/TtscBuildResult";
import type { RunBuildOptions } from "./RunBuildOptions";
import { joinWorkspaceInput } from "./joinWorkspaceInput";

/**
 * Collect the native check hosts' workspace reports for one check cycle.
 * Configs retain their first occurrence. The first reported owner of any
 * delegated config wins, and observations of the same path are joined, so two
 * hosts that disagree leave it as moved (`joinWorkspaceInput`).
 *
 * @evidence contracts/common.md#principled-implementation Every reported config is included once in encounter order. Owner selection requires a nonempty config report, and observed paths accumulate even when no config was delegated.
 * @evidence contracts/common.md#clear-and-simple-design Both one-shot and resident checks use the same collector. Each caller still decides when its check cycle ends.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The collector uses the check hosts' reported owners, paths, and observations. It derives none from diagnostic text or the current filesystem.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the cycle lifetime and conflict precedence.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths pass through with their producer's spelling. The check-report decoder validates them.
 * @evidence contracts/performance.md#efficient-algorithms Each report visits its own configs and observations once. A set indexes unique configs, and successive reports add observations without copying the accumulated record.
 * @evidence contracts/performance.md#reuse-equivalent-work Previously collected configs and observations remain available to later reports in the same cycle. Each new cycle starts fresh.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The collector retains one entry per reported config or input and the first selected owner until the cycle ends. No process or filesystem handle is acquired.
 */
export class WorkspaceCheckReports {
  private configs: Set<string> | undefined;
  private owner: string | undefined;
  private inputs: Record<string, string> | undefined;

  /**
   * Add a host report before the caller evaluates its exit status.
   *
   * @evidence contracts/common.md#principled-implementation A host may supply observations without delegation. Both successful and failed results can supply them.
   * @evidence contracts/common.md#clear-and-simple-design Config and input accumulation occur together, with no compiler or watch effects.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The host report stays intact. Only the cycle-owned set and record are mutated.
   * @evidence contracts/common.md#meaningful-documentation Native prose states when to add reports, including failed checks.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Reported native paths are used as literal keys.
   * @evidence contracts/performance.md#efficient-algorithms Visits only the supplied config list and input record.
   * @evidence contracts/performance.md#reuse-equivalent-work Updates the existing set and input record throughout this cycle.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Retains only unique reported paths and the owner, independent of the number of hosts that report them.
   */
  public add(result: TtscBuildResult): void {
    if (result.workspaceConfigs?.length) {
      const configs = (this.configs ??= new Set());
      this.owner ??= result.workspaceOwner;
      for (const config of result.workspaceConfigs) configs.add(config);
    }
    if (result.workspaceInputs !== undefined) {
      const inputs = (this.inputs ??= {});
      for (const [file, observed] of Object.entries(result.workspaceInputs))
        joinWorkspaceInput(inputs, file, observed);
    }
  }

  /**
   * Publish the consulted inputs and attach delegation to the final result.
   * Call once, after all reports for the cycle have been added.
   *
   * @evidence contracts/common.md#principled-implementation Publication includes an explicitly reported empty input record. A result gains delegation fields only when at least one config was reported.
   * @evidence contracts/common.md#clear-and-simple-design This completes the cycle's workspace handoff without altering how check diagnostics are merged.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Publication errors propagate. The check result always keeps its existing status and diagnostic data.
   * @evidence contracts/common.md#meaningful-documentation Native prose states the single-use completion contract and ordering.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Final publication preserves reported path spelling.
   * @evidence contracts/performance.md#efficient-algorithms Publication hands off the accumulated record, and config serialization walks the set once.
   * @evidence contracts/performance.md#reuse-equivalent-work Completion reuses the reports already collected and returns the original result when no config was delegated.
   * @evidence contracts/performance.md#bound-retention-and-release-resources After completion the caller drops the collector. The published record and returned config array transfer to their consumers.
   */
  public finish(
    result: TtscBuildResult,
    options: Pick<RunBuildOptions, "onWorkspaceInputs">,
  ): TtscBuildResult {
    if (this.inputs !== undefined) options.onWorkspaceInputs?.(this.inputs);
    return this.configs === undefined
      ? result
      : {
          ...result,
          workspaceConfigs: [...this.configs],
          workspaceOwner: this.owner,
        };
  }
}
