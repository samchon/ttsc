import path from "node:path";

import { HostInputMetadataSignatures } from "../../../plugin/internal/load/HostInputMetadataSignatures";
import type { ITtscParsedProjectConfig } from "../../../structures/internal/ITtscParsedProjectConfig";
import { PluginDescriptorInputObserver } from "./PluginDescriptorInputObserver";

/**
 * Tie the project config a descriptor evaluation compiles under to the files
 * that config was read from.
 *
 * @evidence contracts/common.md#principled-implementation An evaluation may be reused only while its inputs hold, so its config is certified only with files that did not move while it was read.
 * @evidence contracts/common.md#clear-and-simple-design The namespace holds the one read of an owning config that a recorded evaluation needs.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The observer that every other input goes through reads the files, so no second fingerprint exists here.
 * @evidence contracts/common.md#meaningful-documentation The prose states what is tied to what.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The namespace only groups the function inside it, which answers for its own paths.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The function inside it owns the order and number of reads.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The grouping itself performs no work to share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The namespace holds no state.
 */
export namespace PluginDescriptorProjectInputs {
  /**
   * Read one owning config while the chain it names stays unchanged.
   *
   * The first read discovers what the config extends. Each later read is
   * accepted when that exact chain, observed before and after it, did not move.
   * If three such reads fail, the last project is still returned, because the
   * program can run under it. Every file seen until then is reported as
   * unstable, so that no later snapshot certifies the torn result. A read that
   * throws reports the same and throws on.
   *
   * @param props.tsconfig The config that owns the module.
   * @param props.readProject Reads that config from the disk.
   * @param props.templateOptions The object `readProject` fills with inherited
   *   template options. It is emptied before each read, since a retry can find
   *   an option gone.
   * @param props.report Takes the observations, as lines of the input report.
   * @param props.invalidate Withdraws the completeness of the evaluation. A
   *   config that cannot name every file it rests on calls it.
   * @returns The accepted project, or the last one read.
   * @evidence contracts/common.md#principled-implementation Equal observations around a read prove which bytes and places it read; directory metadata also shows a candidate that came and went meanwhile.
   * @evidence contracts/common.md#clear-and-simple-design One loop repeats read and observation, and the observation that accepts a read is also the one reported.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Churn that never settles is reported as unstable instead of being accepted after the last attempt.
   * @evidence contracts/common.md#meaningful-documentation The prose states when a read is accepted, what happens otherwise and why the options are emptied.
   * @evidence contracts/portability.md#os-neutral-implementation Paths are resolved by node:path, and the shared observers read them natively on every host.
   * @evidence contracts/performance.md#efficient-algorithms A settled chain costs two reads of the config and two observations of each input; retries end after three.
   * @evidence contracts/performance.md#reuse-equivalent-work The accepting observation is reported as it is, without a third reading of each file.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The observations live for this call and hold no handle.
   */
  export function read<
    T extends Pick<
      ITtscParsedProjectConfig,
      "configInputs" | "configInputsComplete" | "configPaths"
    >,
  >(props: {
    tsconfig: string;
    readProject: () => T;
    templateOptions?: Record<string, unknown>;
    report: (lines: readonly string[]) => void;
    invalidate: () => void;
  }): T {
    const observed = new Set<string>([path.resolve(props.tsconfig)]);
    const refuse = (): void =>
      props.report(
        [...observed].flatMap((resolved) =>
          PluginDescriptorInputObserver.observe(
            { resolved, unstable: true },
            props.invalidate,
          ),
        ),
      );
    const read = (): { inputs: string[]; project: T } => {
      for (const key of Object.keys(props.templateOptions ?? {}))
        delete props.templateOptions![key];
      let project: T;
      try {
        project = props.readProject();
      } catch (error) {
        refuse();
        throw error;
      }
      if (project.configInputsComplete !== true) props.invalidate();
      const inputs = [
        ...new Set(
          [
            props.tsconfig,
            ...project.configPaths,
            ...(project.configInputs ?? []),
          ].map((file) => path.resolve(file)),
        ),
      ].sort();
      for (const input of inputs) observed.add(input);
      return { inputs, project };
    };
    let last = read();
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const before = observe(last.inputs, props.invalidate);
      last = read();
      const after = observe(last.inputs, props.invalidate);
      if (before.proof !== undefined && before.proof === after.proof) {
        props.report(after.lines);
        return last.project;
      }
    }
    refuse();
    return last.project;
  }
}

/**
 * Observe a chain at one moment. The proof joins the reported lines, which name
 * each input, its content and its place, with the metadata of the directories
 * that lack one. It is absent when a path cannot be inspected.
 */
function observe(
  inputs: readonly string[],
  invalidate: () => void,
): { lines: string[]; proof: string | undefined } {
  const lines = inputs.flatMap((resolved) =>
    PluginDescriptorInputObserver.observe({ resolved }, invalidate),
  );
  const signatures = HostInputMetadataSignatures.observeAll(inputs);
  return {
    lines,
    proof:
      signatures === undefined
        ? undefined
        : `${lines.join("")}${JSON.stringify(signatures)}`,
  };
}
