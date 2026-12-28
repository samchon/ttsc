import path from "node:path";

import type { WatchInputPublication } from "../../../compiler/internal/build/WatchInputPublication";
import type {
  TtscPluginSourceInputsHandler,
  TtscProjectInputsHandler,
} from "../../../structures/internal/TtscSingleFileEmitOptions";
import { PluginBuildEnvironmentWitness } from "../source/PluginBuildEnvironmentWitness";

/**
 * What one plugin load tells the watch that owns it, in its order.
 *
 * A load reports the sources of its plugins before it reads or builds them
 * (`sources`). A load that fails reports what can repair it before it throws
 * (`failed`): the Go workspace it observed, and the files its descriptors read.
 *
 * A handler that refuses a report ends the load, and the failed load asks that
 * handler no more. Its refusal is the error then.
 *
 * @evidence contracts/common.md#principled-implementation Each report suspends the load until its handler is done, so a watch listens before the load reads on. A refusal is noted where it arrives, thrown or rejected.
 * @evidence contracts/common.md#clear-and-simple-design The load says what it read and selected. This owner decides whether a handler exists, what a failure still has to tell and how two failures join.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed report is never swallowed, and the names of files carry no proof.
 * @evidence contracts/common.md#meaningful-documentation The prose states the order of the reports and what a refusal means.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths are resolved by Node and passed on as they are.
 * @evidence contracts/performance.md#efficient-algorithms One set of names and one record of observations, each visited once by a failure.
 * @evidence contracts/performance.md#reuse-equivalent-work A failure reports the last selection and the observations the load already made.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Everything here belongs to one load and leaves with it.
 */
export class PluginWatchReports {
  /** What Go was asked under, for the baseline of a retry. */
  private readonly observations: PluginBuildEnvironmentWitness.Record =
    new Map();
  /** What the descriptors read so far, until each of them named its source. */
  private readonly reads = new Set<string>();
  private refused = false;
  private selected: Parameters<TtscPluginSourceInputsHandler> | undefined;

  /**
   * @param root The root of the project the load belongs to.
   * @param handlers What the watch takes; nothing is kept for a missing one.
   */
  public constructor(
    private readonly root: string,
    private readonly handlers: {
      onProjectInputs?: TtscProjectInputsHandler;
      onWatchInputs?: TtscPluginSourceInputsHandler;
    },
  ) {}

  /** Whether the watch takes the sources, which take work to find. */
  public get takesSources(): boolean {
    return this.handlers.onWatchInputs !== undefined;
  }

  /** Takes what Go was asked under; absent when no watch would use it. */
  public get observe():
    | ((witness: PluginBuildEnvironmentWitness.Record) => void)
    | undefined {
    return this.takesSources
      ? (witness) =>
          PluginBuildEnvironmentWitness.retainForRecovery(
            this.observations,
            witness,
          )
      : undefined;
  }

  /** Whether a failure would report what the descriptors read. */
  public get takesReads(): boolean {
    return this.handlers.onProjectInputs !== undefined;
  }

  /**
   * Note files a lookup or an evaluation of a descriptor read.
   *
   * @evidence contracts/common.md#principled-implementation The readers record their inputs, so the names stand whichever way the load ends.
   * @evidence contracts/common.md#clear-and-simple-design One set collects the names of every reader.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No name is judged here.
   * @evidence contracts/common.md#meaningful-documentation The summary states whose files are meant.
   * @evidence contracts/portability.md#os-neutral-implementation Node resolves the native path.
   * @evidence contracts/performance.md#efficient-algorithms One insertion per name, and none without a handler.
   * @evidence contracts/performance.md#reuse-equivalent-work A name that several readers share is kept once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The names are kept until the descriptors are done.
   */
  public read(files: Iterable<string>): void {
    if (this.takesReads)
      for (const file of files) this.reads.add(path.resolve(file));
  }

  /**
   * Note that each descriptor named its source. From here on a failure is
   * repaired in the sources.
   *
   * @evidence contracts/common.md#principled-implementation A descriptor that gave its answer is not what a later failure needs changed.
   * @evidence contracts/common.md#clear-and-simple-design The load marks the step, and `failed` follows from what is left.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only the load, which knows the step, calls it.
   * @evidence contracts/common.md#meaningful-documentation The prose states what changes for a failure.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path is interpreted.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One set is emptied.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing is computed.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The names are released.
   */
  public described(): void {
    this.reads.clear();
  }

  /**
   * Report the sources of the plugins, and wait until the watch has them.
   *
   * @evidence contracts/common.md#principled-implementation The load continues only after the handler is done, so an edit after a source is read is heard.
   * @evidence contracts/common.md#clear-and-simple-design The last report is kept as the selection a failure repeats.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A refusal is thrown into the load, not logged.
   * @evidence contracts/common.md#meaningful-documentation The summary states what is waited for.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The handler gets the paths as given.
   * @evidence contracts/performance.md#efficient-algorithms One call of the handler, and none without one.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each step of a load has its own report.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The last report is kept for one load.
   */
  public *sources(
    ...report: Parameters<TtscPluginSourceInputsHandler>
  ): WatchInputPublication.Sequence<void> {
    if (this.handlers.onWatchInputs === undefined) return;
    this.selected = report;
    try {
      yield this.handlers.onWatchInputs(
        report[0],
        report[1],
        report[2],
        report[3],
      );
    } catch (error) {
      this.refused = true;
      throw error;
    }
  }

  /**
   * Report what can repair a load that failed, and throw its error. If a report
   * fails too, both failures are thrown together.
   *
   * @evidence contracts/common.md#principled-implementation The repair names are out before the error, so a watch that hears of the failure listens to them already.
   * @evidence contracts/common.md#clear-and-simple-design One end of a failed load serves every failure in it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The error of the load is always part of what is thrown.
   * @evidence contracts/common.md#meaningful-documentation The prose states the order and how two failures join.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The witness owner reads the native state.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the observations and one sort of the names.
   * @evidence contracts/performance.md#reuse-equivalent-work The observations of the load are the baseline of its retry.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Nothing outlives the thrown error.
   */
  public *failed(error: unknown): WatchInputPublication.Sequence<never> {
    if (this.refused) throw error;
    const { onProjectInputs, onWatchInputs } = this.handlers;
    if (
      onWatchInputs !== undefined &&
      this.selected !== undefined &&
      this.observations.size !== 0
    ) {
      const moved = new Set<string>();
      const retry = new Map(
        PluginBuildEnvironmentWitness.retryBaseline(this.observations, (key) =>
          moved.add(key),
        ),
      );
      const workspace = PluginBuildEnvironmentWitness.watchInputs(
        [retry],
        this.root,
      );
      const repaired = Object.entries(workspace)
        .filter(([, { entries }]) => entries.some(([key]) => moved.has(key)))
        .map(([anchor]) => anchor);
      try {
        yield onWatchInputs(
          this.selected[0],
          this.selected[1],
          workspace,
          repaired,
        );
      } catch (publicationError) {
        throw unpublished(
          error,
          "Go workspace recovery inputs",
          publicationError,
        );
      }
    }
    if (onProjectInputs !== undefined && this.reads.size !== 0) {
      const files = [...this.reads].sort();
      try {
        yield onProjectInputs({
          files,
          globs: [],
          reloadFiles: files,
          root: this.root,
        });
      } catch (publicationError) {
        throw unpublished(
          error,
          "the files that repair a descriptor",
          publicationError,
        );
      }
    }
    throw error;
  }
}

/** Join the failure of a load with that of telling a watch what repairs it. */
function unpublished(
  error: unknown,
  what: string,
  publicationError: unknown,
): AggregateError {
  return new AggregateError(
    [error, publicationError],
    `${messageOf(error)}\nttsc: could not publish ${what}: ${messageOf(publicationError)}`,
  );
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
