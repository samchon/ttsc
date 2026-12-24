import type { createResolutionInputRecorder } from "../../../plugin/internal/load/createResolutionInputRecorder";
import { PluginDescriptorInputObservation } from "./PluginDescriptorInputObservation";
import { PluginDescriptorInputReport } from "./PluginDescriptorInputReport";

/**
 * Record the module inputs of an isolated plugin descriptor evaluation.
 *
 * One recorder serves the process. Several hooks can see one resolution: the
 * CommonJS evaluator's own hook delegates to the ttsx hooks below it, and a
 * runtime whose `require.resolve` bypasses hooks goes through an owned
 * `require`. Only the outermost of them records it, so each resolution is
 * searched once and each path is read once.
 *
 * Newly read inputs are reported as each resolution settles, not when the
 * evaluation ends: a nested process that inherits the hooks then leaves its
 * records behind even when it is killed, and the parent, which finds lines the
 * evaluator does not own, refuses the evaluation. Any failure here withdraws
 * completeness and never replaces the outcome of the resolution.
 *
 * Everything is a no-op while recording is suspended
 * (`TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE`).
 *
 * @evidence contracts/common.md#principled-implementation The shared recorder decides what a resolution reads, before the resolver runs; the outermost hook sees the answer the program gets, and a recorder failure refuses completeness.
 * @evidence contracts/common.md#clear-and-simple-design One owner of the process's recorder stands between the hooks, which bracket resolutions, and the report, which carries records.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No candidate rule is repeated here, no resolver method is replaced, and a withdrawn input is reported as unstable rather than read again.
 * @evidence contracts/common.md#meaningful-documentation The prose states why only the outermost hook records and why records are not held back.
 * @evidence contracts/portability.md#os-neutral-implementation Paths and URLs pass unchanged to the recorder, which owns their native interpretation.
 * @evidence contracts/performance.md#efficient-algorithms A nested hook costs a comparison with the innermost open resolution, and each settled one reports only the inputs it added or withdrew.
 * @evidence contracts/performance.md#reuse-equivalent-work All hooks and both evaluators share one ledger, so a path one resolution read is not read by the next.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The recorder lives as long as the isolated evaluator and holds one record per distinct input; open resolutions leave the stack when they settle.
 */
export namespace PluginDescriptorInputRecorder {
  /**
   * One open resolution: the request it answers and the recorder's token.
   *
   * @evidence contracts/common.md#principled-implementation The request pair is what an inner hook compares to recognize the resolution an outer hook records, and the token ties the end to its beginning.
   * @evidence contracts/common.md#clear-and-simple-design Three fields carry what the nesting check and the settlement read.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The token stays opaque, so no hook can alter what the recorder observed.
   * @evidence contracts/common.md#meaningful-documentation The prose states what the record stands for.
   * @evidence contracts/portability.md#os-neutral-implementation Specifier and parent keep the spelling the hook received.
   * @evidenceExclude contracts/performance.md#efficient-algorithms A record type runs no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work A record type reuses no work.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The stack of open resolutions owns the lifetime.
   */
  export type Resolution = {
    readonly specifier: string;
    readonly parent: string | undefined;
    readonly token: object;
  };

  /**
   * Observe what a resolution will read, before the resolver runs.
   *
   * @param specifier The requested module.
   * @param parent The importer, a path or a file URL, if there is one.
   * @returns The open resolution to {@link end}, or `undefined` when recording
   *   is suspended or an outer hook already records this one.
   * @evidence contracts/common.md#principled-implementation The observation precedes the resolver, and a request equal to the innermost open one is the same resolution seen by a lower hook.
   * @evidence contracts/common.md#clear-and-simple-design The nesting check, the observation and the push are the whole operation.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A recorder failure withdraws completeness instead of returning a resolution that proves nothing.
   * @evidence contracts/common.md#meaningful-documentation The prose states when it runs, and the return tag when nothing is opened.
   * @evidence contracts/portability.md#os-neutral-implementation A parent path or file URL passes unchanged to the recorder, which interprets it natively.
   * @evidence contracts/performance.md#efficient-algorithms One comparison with the innermost entry decides nesting; the recorder owns the search.
   * @evidence contracts/performance.md#reuse-equivalent-work A nested hook opens nothing, so each resolution is searched once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The entry it pushes leaves the stack in end.
   */
  export function begin(
    specifier: string,
    parent: string | undefined,
  ): Resolution | undefined {
    const outer = open.at(-1);
    if (outer?.specifier === specifier && outer.parent === parent)
      return undefined;
    const token = attempt((recorder) =>
      recorder.beginResolution(specifier, parent),
    );
    if (token === undefined) return undefined;
    const resolution = { specifier, parent, token };
    open.push(resolution);
    return resolution;
  }

  /**
   * Settle what {@link begin} returned with the selected module, a path or a
   * file URL, or with `undefined` and what was thrown when the resolution
   * failed.
   *
   * @evidence contracts/common.md#principled-implementation A failed resolution settles too, because the paths it found missing decide its outcome as well.
   * @evidence contracts/common.md#clear-and-simple-design It closes the entry, hands the selection to the recorder and reports the difference.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Recording failures refuse completeness and never replace the resolver's outcome.
   * @evidence contracts/common.md#meaningful-documentation The prose states both outcomes a caller passes.
   * @evidence contracts/portability.md#os-neutral-implementation The selection keeps its path or URL spelling for the recorder.
   * @evidence contracts/performance.md#efficient-algorithms The entry is found from the innermost end of the stack, and only added or withdrawn inputs are reported.
   * @evidence contracts/performance.md#reuse-equivalent-work Inputs an earlier resolution reported are not reported again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The open entry is removed before the recorder runs, so a failure leaves none behind.
   */
  export function end(
    resolution: Resolution | undefined,
    selected: string | undefined,
    error?: unknown,
  ): void {
    if (resolution === undefined) return;
    open.splice(open.lastIndexOf(resolution), 1);
    attempt((recorder) => {
      recorder.endResolution(resolution.token, selected, error);
      report(recorder);
    });
  }

  /**
   * Record a file the evaluation loads outside a resolution. One that was
   * loaded before this call names the earliest moment `since` when that can
   * have been, in milliseconds of the system clock.
   *
   * @evidence contracts/common.md#principled-implementation A file loaded without a resolution decides the evaluation as much as a resolved module does.
   * @evidence contracts/common.md#clear-and-simple-design One recorder call and one report.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unreadable file is recorded as the recorder observes it, and a failure refuses completeness.
   * @evidence contracts/common.md#meaningful-documentation The prose states which files need this entry and what `since` means.
   * @evidence contracts/portability.md#os-neutral-implementation The path passes unchanged to the recorder.
   * @evidence contracts/performance.md#efficient-algorithms One input is observed and only the difference is reported.
   * @evidence contracts/performance.md#reuse-equivalent-work The shared ledger answers a path a resolution already read.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The recorder owns the record; this call retains nothing.
   */
  export function recordFile(file: string, since?: number): void {
    attempt((recorder) => {
      recorder.recordFile(file, since);
      report(recorder);
    });
  }

  /**
   * Re-read every input once the evaluation ended, report those that moved, and
   * return the proof of the others.
   *
   * @evidence contracts/common.md#principled-implementation The second reading proves that an input held during the evaluation; one that moved is reported and left out of the proof.
   * @evidence contracts/common.md#clear-and-simple-design The recorder compares, this operation reports and returns its result.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Suspended or failed recording returns an incomplete, empty proof, never a guessed one.
   * @evidence contracts/common.md#meaningful-documentation The prose states the second reading and what the result excludes.
   * @evidence contracts/portability.md#os-neutral-implementation The recorder owns native path and metadata reading.
   * @evidence contracts/performance.md#efficient-algorithms Each distinct input is read once more, however many resolutions used it.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The final reading has to be new; reusing the first would prove nothing.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The result belongs to the caller, and the recorder keeps the process's lifetime.
   */
  export function finish(): ReturnType<
    createResolutionInputRecorder.Recorder["finish"]
  > {
    return (
      attempt((recorder) => {
        const result = recorder.finish();
        report(recorder);
        return result;
      }) ?? { complete: false, hashes: {}, inputs: [], realpaths: {} }
    );
  }
}

let current: createResolutionInputRecorder.Recorder | undefined;
let loading = false;

/** The resolutions being recorded, the innermost last. */
const open: PluginDescriptorInputRecorder.Resolution[] = [];

/** Run one operation of the active recorder, refusing completeness if it fails. */
function attempt<T>(
  operation: (recorder: createResolutionInputRecorder.Recorder) => T,
): T | undefined {
  if (loading || process.env.TTSC_PLUGIN_DESCRIPTOR_INPUTS_ACTIVE !== "1")
    return undefined;
  try {
    if (current === undefined) {
      // Loading the recorder resolves through the hooks that ask for it.
      loading = true;
      try {
        const loaded: typeof import("../../../plugin/internal/load/createResolutionInputRecorder") = require("../../../plugin/internal/load/createResolutionInputRecorder");
        current = loaded.createResolutionInputRecorder();
      } finally {
        loading = false;
      }
    }
    return operation(current);
  } catch {
    PluginDescriptorInputObservation.invalidate();
    return undefined;
  }
}

/** Report the inputs the recorder added or withdrew since the last report. */
function report(recorder: createResolutionInputRecorder.Recorder): void {
  PluginDescriptorInputReport.append(
    recorder.takeInputs().map((input) => `${JSON.stringify(input)}\n`),
  );
}
