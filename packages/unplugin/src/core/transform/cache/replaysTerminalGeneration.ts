import { TtscPassVerdictError } from "../errors/TtscPassVerdictError";
import type { TtscTerminalGenerationError } from "../errors/TtscTerminalGenerationError";
import { TtscUnstableGenerationError } from "../errors/TtscUnstableGenerationError";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { failedGenerationEnvironmentChanged } from "../generation/failedGenerationEnvironmentChanged";
import { generationEnvironmentMatches } from "../validation/generationEnvironmentMatches";

/**
 * Whether a terminal verdict still answers for this delivery.
 *
 * A pass verdict reuses the pass's disk observations. Each delivery still
 * supplies its own environment, so a compiler failure must match its declared
 * reads and any digest captured for undeclared reads.
 *
 * An unstable generation must still match every variable the plugin read. Each
 * delivery supplies its own compiler environment, even when the disk comparison
 * shares one project walk per event-loop turn (#3478). Inside a pass, only a
 * verdict captured in that pass is replayed; one captured in an earlier pass
 * grants a fresh attempt.
 *
 * Across passes the two kinds part company. A pass verdict is not replayed,
 * because a new pass is the first boundary at which the host itself claims
 * something may have changed, and the verdict was never confirmed against the
 * disk; the caller then proves a compiler failure's generation through ordinary
 * admission and attempts an exception again. An unstable generation was
 * confirmed, so it keeps its own rule: one fresh attempt per pass, and
 * otherwise replayed until that recorded environment provably moves.
 *
 * @evidence contracts/common.md#principled-implementation Both verdicts require matching plugin reads. A pass verdict also requires its original epoch and an unstable generation must still match disk.
 * @evidence contracts/common.md#clear-and-simple-design Explicit error-kind branches preserve their different evidence instead of applying one blanket retry policy to every terminal error.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown error kinds are not authorized for replay, and epoch equality cannot replace an unstable generation's environment proof.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs and branch comments explain why pass failures and recorded instability have different replay boundaries.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing; the verdict objects belong to the cache entry.
 * @evidence contracts/performance.md#efficient-algorithms Epoch checks precede variable lookups and the sorted digest for undeclared reads. Only matching unstable verdicts need source hashing and the turn-shared project walk.
 * @evidence contracts/performance.md#reuse-equivalent-work Each delivery validates plugin reads independently of shared disk observations.
 * @evidence contracts/portability.md#os-neutral-implementation The common comparator folds environment names on Windows. Disk confirmation uses the supplied native source path, filesystem operations and captured identity.
 */
export function replaysTerminalGeneration(
  terminal: TtscTerminalGenerationError,
  epoch: number | undefined,
  props: {
    /** The environment a new compile of this delivery would receive. */
    compilerEnvironment: NodeJS.ProcessEnv;
    currentFile: string;
    currentSource: string;
    filesystem: TtscTransformFilesystemOperations;
  },
): boolean {
  if (terminal instanceof TtscPassVerdictError) {
    return (
      epoch !== undefined &&
      terminal.epoch === epoch &&
      terminal.matchesEnvironment(props.compilerEnvironment)
    );
  }
  if (!(terminal instanceof TtscUnstableGenerationError)) {
    return false;
  }
  // A new pass grants a fresh attempt even with unchanged inputs.
  if (
    epoch !== undefined &&
    terminal.validation.cached.deliveryEpoch !== epoch
  ) {
    return false;
  }
  const { result, compilerArguments } = terminal.validation.cached;
  return (
    (result.type === "exception" ||
      generationEnvironmentMatches(
        result,
        compilerArguments?.wholeEnvironment,
        props.compilerEnvironment,
      )) &&
    !failedGenerationEnvironmentChanged(terminal.validation, props)
  );
}
