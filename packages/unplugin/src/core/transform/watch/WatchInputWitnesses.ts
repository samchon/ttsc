import path from "node:path";
import { isMissingPathError } from "ttsc/internal/missing-path";

import { refreshProcessClockReference } from "../clock/refreshProcessClockReference";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { inputMetadataEvidence } from "../inputs/inputMetadataEvidence";
import { metadataSignatureMatches } from "../validation/proveWithMetadataSignature";
import type { TtscWatchInputBaseline } from "./TtscWatchInputBaseline";
import { captureWatchInputBaseline } from "./captureWatchInputBaseline";
import { createWatchInputObservation } from "./captureWatchInputBaselines";

/**
 * Current baselines of a project's inputs for a process that checks many
 * records against the same inputs (samchon/ttsc#2273).
 *
 * The process keeps the last proven baseline of each input with the metadata it
 * was read under. A round answers each input once. An input whose metadata
 * still holds is answered without reading its content, by the rule of the other
 * validators: the signature is separable against a clock reference minted
 * before the round's first observation (`stampSeparable`), and the input still
 * lies in the directory it was proven in. An input whose own name is a link or
 * an alias is resolved again. A missing input holds while `lstat` reports it
 * missing below the same directory.
 *
 * A listing, a native predicate or a plugin tree is a fact about other paths,
 * so no signature of the input stands for it. A round captures it once.
 *
 * @evidence contracts/common.md#principled-implementation A baseline is kept only when the metadata around its reads was equal and separable, the resolver answered twice alike, and a read or a proven absence produced it. Anything else is captured by the two-phase owner and kept by nobody.
 * @evidence contracts/common.md#clear-and-simple-design One object owns the kept baselines; capture, metadata evidence and clock minting stay with their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A round never answers from an earlier round without a new observation of the input, and an unreadable input earns no reuse.
 * @evidence contracts/common.md#meaningful-documentation The comment states what a round reuses, on which proof, and which facts are never reused.
 * @evidence contracts/portability.md#os-neutral-implementation Every observation uses the supplied filesystem view and its path identity context.
 * @evidence contracts/performance.md#efficient-algorithms A round costs one clock mint, one resolution per distinct directory and one metadata read per distinct input whose baseline holds.
 * @evidence contracts/performance.md#reuse-equivalent-work Content is read again only when an input's metadata moved or cannot prove it.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One baseline per distinct input spelling is kept until the owner is released. No handle, watcher or timer is held.
 */
export class WatchInputWitnesses {
  private readonly witnesses = new Map<string, IWitness>();

  public constructor(
    /** Project whose plugin cache records prove a plugin tree. */
    private readonly projectRoot: string,

    /** Coherent view every observation of this owner reads. */
    private readonly filesystem: TtscTransformFilesystemOperations = DEFAULT_FILESYSTEM_OPERATIONS,
  ) {}

  /**
   * Open one round, whose answers share the observations made since it opened.
   * Use a round only within one synchronous stretch: an answer states the input
   * at the time of its first question.
   *
   * The returned function answers one absolute input spelling with the facts
   * the options ask for, or `undefined` when the input did not hold still.
   *
   * @evidence contracts/common.md#principled-implementation The clock reference is minted before the first metadata read of the round, as the separability rule requires.
   * @evidence contracts/common.md#clear-and-simple-design The closure holds the round's identity context and answers, so ending the round drops both.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Each distinct question is observed in this round; only its repetition is shared.
   * @evidence contracts/common.md#meaningful-documentation The comment states the round's lifetime and the undefined answer.
   * @evidence contracts/portability.md#os-neutral-implementation The round's identity context resolves aliases through the supplied view.
   * @evidence contracts/performance.md#efficient-algorithms A round without an ordinary input mints nothing.
   * @evidence contracts/performance.md#reuse-equivalent-work Questions about one input and one set of facts share an answer.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Answers and path identities end with the round.
   */
  public round(): (
    file: string,
    options?: Omit<CaptureOptions, "projectRoot">,
  ) => TtscWatchInputBaseline | undefined {
    const answers = new Map<string, TtscWatchInputBaseline | undefined>();
    let observation: Observation | undefined;
    return (file, options = {}) => {
      const wider: string[] = [...(options.nativePredicates ?? [])].sort();
      if (options.tree === true) wider.push("tree");
      if (options.accessibleEntries === true) wider.push("entries");
      const key = [file, ...wider].join("\0");
      if (answers.has(key)) return answers.get(key);
      let baseline: TtscWatchInputBaseline | undefined;
      if (wider.length === 0) {
        if (observation === undefined) {
          refreshProcessClockReference(this.projectRoot, this.filesystem);
          observation = createWatchInputObservation(this.filesystem);
        }
        baseline = this.observe(file, observation);
      } else {
        baseline = this.capture(file, options);
      }
      answers.set(key, baseline);
      return baseline;
    };
  }

  /** Answer one input from its kept baseline, or read it and keep the new one. */
  private observe(
    file: string,
    observation: Observation,
  ): TtscWatchInputBaseline | undefined {
    const { identities } = observation;
    const directory = identities.resolve(path.dirname(file));
    const witness = this.witnesses.get(file);
    if (witness?.signature === null && this.absent(file)) {
      if (witness.directory === directory.key) return witness.baseline;
    }
    const before = inputMetadataEvidence(file, this.filesystem);
    if (
      witness !== undefined &&
      metadataSignatureMatches(before, witness.signature ?? undefined) &&
      (witness.renamed
        ? identities.resolve(file).key === witness.baseline.identity
        : directory.key === witness.directory)
    )
      return witness.baseline;

    this.witnesses.delete(file);
    if (before === undefined ? !this.absent(file) : !before.separable)
      return this.capture(file);
    const baseline = observation.baseline(file, {});
    const physical = identities.resolve(file).path;
    // Only what a read or a proven absence produced may be stood for.
    if (
      before === undefined
        ? baseline.stat !== "missing" || !this.absent(file)
        : baseline.stat === "missing" ||
          (baseline.stat === "file" && baseline.graphReadHash === null) ||
          baseline.realpath.path !== physical ||
          inputMetadataEvidence(file, this.filesystem)?.signature !==
            before.signature
    )
      return this.capture(file);
    this.witnesses.set(file, {
      baseline,
      directory: directory.key,
      renamed: path.join(directory.path, path.basename(file)) !== physical,
      signature: before?.signature ?? null,
    });
    return baseline;
  }

  /** The two-phase capture, for whatever one metadata signature cannot prove. */
  private capture(
    file: string,
    options: CaptureOptions = {},
  ): TtscWatchInputBaseline | undefined {
    return captureWatchInputBaseline(file, this.filesystem, {
      ...options,
      projectRoot: this.projectRoot,
    });
  }

  /** Whether the path itself is missing, rather than unreadable or dangling. */
  private absent(file: string): boolean {
    try {
      this.filesystem.lstat(file);
      return false;
    } catch (error) {
      return isMissingPathError(error);
    }
  }
}

type CaptureOptions = NonNullable<
  Parameters<typeof captureWatchInputBaseline>[2]
>;

type Observation = ReturnType<typeof createWatchInputObservation>;

/** The last proven baseline of one input spelling. */
interface IWitness {
  baseline: TtscWatchInputBaseline;

  /** Identity of the directory the spelling lay in. */
  directory: string;

  /** Whether the input's own name resolves to another one. */
  renamed: boolean;

  /** Metadata the baseline was read under, or `null` for a missing input. */
  signature: string | null;
}
