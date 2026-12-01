import path from "node:path";

import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";
import { resultFilesystem } from "../cache/resultFilesystem";
import { derivationIdentity } from "../envelope/derivationIdentity";
import { envelopeDerivation } from "../envelope/envelopeDerivation";
import { hostInputRealpath } from "../inputs/hostInputRealpath";
import { sameHostInputRealpath } from "../inputs/sameHostInputRealpath";

/**
 * Whether inputs still lie where the generation recorded them, for the
 * deliveries of one drain round (samchon/ttsc#1964, samchon/ttsc#1971).
 *
 * A metadata signature names a file and not the directories it is reached
 * through. Pnpm hard-links the identical files of two dependency sets to one
 * inode. A directory link moved from one set to the other then leaves every
 * stamp equal, while the file's own imports resolve elsewhere. The signature
 * therefore stands for a recorded real path only while the input's directory
 * still resolves to the one last proven.
 *
 * A round resolves each directory once. An input recorded without a link on its
 * path needs no resolution while the host tracker hears, because replacing one
 * of its directories is an event.
 *
 * @evidence contracts/common.md#principled-implementation A file that is no link lies in its directory, and a link's own metadata is in the signature, so an unmoved directory keeps the recorded real path.
 * @evidence contracts/common.md#clear-and-simple-design One object answers where inputs lie; the validators keep their own metadata, content and sharing decisions.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An unproven directory never rejects by itself: it only withholds the signature, and the recorded state is replayed.
 * @evidence contracts/common.md#meaningful-documentation The comment names the retarget a signature misses and when no resolution is needed.
 * @evidence contracts/portability.md#os-neutral-implementation Native resolution and the generation's path identity decide; spellings only select which inputs need it, and a difference only costs a resolution.
 * @evidence contracts/performance.md#efficient-algorithms One native resolution per distinct directory and round, and one per input whose file name is itself resolved, the first time its directory is seen.
 * @evidence contracts/performance.md#reuse-equivalent-work Directory answers serve one round; the directory each input was proven under serves the generation.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Directory answers end with the round, and the generation's records are held weakly and bounded by its input spellings.
 */
export class TtscInputLocations {
  private readonly directories = new Map<string, string | null>();

  /** @param cached Generation whose recorded real paths are compared. */
  public constructor(private readonly cached: TtscCachedProjectTransform) {}

  /**
   * The real path the generation recorded for an input, or `undefined` when it
   * recorded none.
   *
   * @evidence contracts/common.md#principled-implementation A predicate-bearing spelling answers with its observed real path and any other with its graph proof, the two values replay compares.
   * @evidence contracts/common.md#clear-and-simple-design One selector keeps the two recorded forms out of the validators.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed resolution records no location and is left to replay.
   * @evidence contracts/common.md#meaningful-documentation The comment defines the absent answer.
   * @evidence contracts/portability.md#os-neutral-implementation Identities come from the generation's path identity context.
   * @evidence contracts/performance.md#efficient-algorithms Two record lookups and one memoized identity.
   * @evidence contracts/performance.md#reuse-equivalent-work The generation's identity memo serves every delivery.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The selector stores nothing.
   */
  public recorded(input: string): string | undefined {
    const observation =
      this.cached.externalInputObservations?.[path.resolve(input)];
    if (observation !== undefined)
      return observation.realpath?.ok === true
        ? observation.realpath.path
        : undefined;
    const recorded = this.cached.externalInputRealpaths;
    if (recorded === undefined) return undefined;
    const identity = derivationIdentity(envelopeDerivation(this.cached), input);
    return Object.prototype.hasOwnProperty.call(recorded, identity)
      ? (recorded[identity] ?? undefined)
      : undefined;
  }

  /**
   * Whether an input was recorded behind a link, on a path of its own below the
   * project or anywhere outside it.
   *
   * @evidence contracts/common.md#principled-implementation Spelling and real path differ exactly when a component is a link or an alias; a path equal below both roots differs only in the root, whose identity each delivery verifies.
   * @evidence contracts/common.md#clear-and-simple-design A comparison of two recorded spellings needs no filesystem access.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A difference that is only case or an alternate name counts as a link, which costs a resolution and never a proof.
   * @evidence contracts/common.md#meaningful-documentation The comment states which paths count.
   * @evidence contracts/portability.md#os-neutral-implementation Both root spellings come from the generation, so linked and temporary roots are compared without a platform branch.
   * @evidence contracts/performance.md#efficient-algorithms Path arithmetic once per spelling and generation.
   * @evidence contracts/performance.md#reuse-equivalent-work The answer is kept for the generation, whose records do not change.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One flag per recorded spelling, released with the generation.
   */
  public linked(input: string, recorded: string): boolean {
    const { linked } = generationLocations(this.cached);
    const spelled = nativeSpelling(input);
    let answer = linked.get(spelled);
    if (answer === undefined) {
      const target = nativeSpelling(recorded);
      const { physical, spelling } = envelopeDerivation(this.cached).project;
      const below = path.relative(path.resolve(spelling), spelled);
      answer =
        spelled !== target &&
        (below.startsWith("..") ||
          path.isAbsolute(below) ||
          below !== path.relative(path.resolve(physical), target));
      linked.set(spelled, answer);
    }
    return answer;
  }

  /**
   * Whether an input's location must be resolved before its signature can stand
   * for it: a link leads to it, or the host tracker may not have heard one of
   * its directories being replaced.
   *
   * @evidence contracts/common.md#principled-implementation A replaced directory is an event of the host tracker, so only its healthy silence excuses the resolution of a linkless path.
   * @evidence contracts/common.md#clear-and-simple-design One predicate combines the recorded link with the tracker's current authority.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Any recorded event or lost authority requires the resolution rather than judging which path it named.
   * @evidence contracts/common.md#meaningful-documentation The comment states both reasons.
   * @evidence contracts/portability.md#os-neutral-implementation The tracker's own fields state its authority; no platform branch exists here.
   * @evidence contracts/performance.md#efficient-algorithms Constant field reads and one memoized spelling comparison.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The tracker's state is asked by each delivery, because its silence proves nothing for another.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate stores nothing.
   */
  public needed(input: string, recorded: string): boolean {
    const host = this.cached.hostInputMutationTracker;
    return (
      host === undefined ||
      host.failed ||
      host.unverified === true ||
      host.changesOmitted ||
      host.changes.size !== 0 ||
      this.linked(input, recorded)
    );
  }

  /**
   * The physical directory an input lies in now, or `null` when it resolves to
   * none.
   *
   * @evidence contracts/common.md#principled-implementation The native resolver follows every component above the input.
   * @evidence contracts/common.md#clear-and-simple-design One memo holds the round's answers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed resolution is kept as a failure and proves no location.
   * @evidence contracts/common.md#meaningful-documentation The comment defines the failed answer.
   * @evidence contracts/portability.md#os-neutral-implementation The generation's filesystem view resolves the path.
   * @evidence contracts/performance.md#efficient-algorithms One native resolution per distinct directory and round.
   * @evidence contracts/performance.md#reuse-equivalent-work Every input of a directory shares its answer within the round.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The memo ends with the round.
   */
  public directory(input: string): string | null {
    const spelled = path.dirname(path.resolve(input));
    let physical = this.directories.get(spelled);
    if (physical === undefined) {
      physical = hostInputRealpath(
        spelled,
        resultFilesystem(this.cached.result),
      );
      this.directories.set(spelled, physical);
    }
    return physical;
  }

  /**
   * Whether an input still lies at its recorded real path. `false` leaves the
   * decision to the replay of the recorded state.
   *
   * @evidence contracts/common.md#principled-implementation A directory already proven for this input answers; another one answers only when the input's path in it, or the input's own resolution, is the recorded one.
   * @evidence contracts/common.md#clear-and-simple-design The proven directory is recorded in the one place that compares it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unresolved directory proves nothing, and a different spelling is resolved rather than assumed equal.
   * @evidence contracts/common.md#meaningful-documentation The comment states who decides after a negative answer.
   * @evidence contracts/portability.md#os-neutral-implementation Real paths compare through the generation's path identity.
   * @evidence contracts/performance.md#efficient-algorithms A proven directory costs a lookup; an unproven one adds at most one resolution of the input.
   * @evidence contracts/performance.md#reuse-equivalent-work The proven directory serves every later delivery of the generation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One directory per recorded spelling, released with the generation.
   */
  public holds(input: string, recorded: string): boolean {
    const directory = this.directory(input);
    if (directory === null) return false;
    const spelled = nativeSpelling(input);
    const { proven } = generationLocations(this.cached);
    if (proven.get(spelled) === directory) return true;
    if (
      path.join(directory, path.basename(spelled)) !==
        nativeSpelling(recorded) &&
      !sameHostInputRealpath(
        recorded,
        hostInputRealpath(input, resultFilesystem(this.cached.result)),
        envelopeDerivation(this.cached).identityContext,
      )
    )
      return false;
    proven.set(spelled, directory);
    return true;
  }

  /**
   * Record the directory, resolved before the replay, under which a replay just
   * proved an input's recorded state.
   *
   * @evidence contracts/common.md#principled-implementation Replay compares the recorded real path itself, so the directory resolved before it is the proven one.
   * @evidence contracts/common.md#clear-and-simple-design The replaying validator supplies the directory; this owner keeps it.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An unresolved directory is not recorded.
   * @evidence contracts/common.md#meaningful-documentation The comment states the required order.
   * @evidence contracts/portability.md#os-neutral-implementation The resolver's own spelling is kept and compared exactly.
   * @evidence contracts/performance.md#efficient-algorithms One map write.
   * @evidence contracts/performance.md#reuse-equivalent-work Later deliveries of the generation skip the replay while the directory holds.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One directory per recorded spelling, released with the generation.
   */
  public adopt(input: string, directory: string | null): void {
    if (directory !== null)
      generationLocations(this.cached).proven.set(
        nativeSpelling(input),
        directory,
      );
  }
}

interface IGenerationLocations {
  /** Whether each input was recorded behind a link. */
  linked: Map<string, boolean>;

  /** The directory each input was last proven under. */
  proven: Map<string, string>;
}

const GENERATIONS = new WeakMap<
  TtscCachedProjectTransform,
  IGenerationLocations
>();

function generationLocations(
  cached: TtscCachedProjectTransform,
): IGenerationLocations {
  let locations = GENERATIONS.get(cached);
  if (locations === undefined) {
    locations = { linked: new Map(), proven: new Map() };
    GENERATIONS.set(cached, locations);
  }
  return locations;
}

/** The absolute path in one spelling; the compiler can lower a drive letter. */
function nativeSpelling(file: string): string {
  const absolute = path.resolve(file);
  return /^[a-z]:/.test(absolute)
    ? absolute[0]!.toUpperCase() + absolute.slice(1)
    : absolute;
}
