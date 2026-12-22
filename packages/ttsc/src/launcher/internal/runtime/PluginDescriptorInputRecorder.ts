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
  /** One resolution this hook records, or `undefined` when it does not. */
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
   * @returns The open resolution to {@link end}, or `undefined` when recording is
   *   suspended or an outer hook already records this one.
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
   * file URL, or with `undefined` when the resolution failed.
   */
  export function end(
    resolution: Resolution | undefined,
    selected: string | undefined,
  ): void {
    if (resolution === undefined) return;
    open.splice(open.lastIndexOf(resolution), 1);
    attempt((recorder) => {
      recorder.endResolution(resolution.token, selected);
      report(recorder);
    });
  }

  /** Record a file the evaluation loads outside a resolution. */
  export function recordFile(file: string): void {
    attempt((recorder) => {
      recorder.recordFile(file);
      report(recorder);
    });
  }

  /**
   * Re-read every input once the evaluation ended, report those that moved, and
   * return the proof of the others.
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
