import { TtscPassVerdictError } from "../errors/TtscPassVerdictError";
import type { TtscTerminalGenerationError } from "../errors/TtscTerminalGenerationError";
import { TtscUnstableGenerationError } from "../errors/TtscUnstableGenerationError";
import type { TtscTransformFilesystemOperations } from "../filesystem/TtscTransformFilesystemOperations";
import { failedGenerationEnvironmentChanged } from "../generation/failedGenerationEnvironmentChanged";
import { environmentInputMismatch } from "../validation/environmentInputMismatch";

/**
 * Whether a terminal verdict still answers for this delivery.
 *
 * A pass verdict is replayed without re-probing anything inside the pass that
 * produced it: the pass settles every delivery against the state it started
 * from, so re-walking the project once per module would spend exactly the cost
 * this gate exists to remove.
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
 * @evidence contracts/common.md#principled-implementation A pass verdict replays only in its own epoch; an unstable-generation verdict requires its recorded environment to remain unchanged and permits a new attempt in a new pass.
 * @evidence contracts/common.md#clear-and-simple-design Explicit error-kind branches preserve their different evidence instead of applying one blanket retry policy to every terminal error.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown error kinds are not authorized for replay, and epoch equality cannot replace an unstable generation's environment proof.
 * @evidence contracts/common.md#meaningful-documentation The paragraphs and branch comments explain why pass failures and recorded instability have different replay boundaries.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing; the verdict objects belong to the cache entry.
 * @evidence contracts/performance.md#efficient-algorithms Error-kind and epoch guards precede one lookup per recorded variable, with one Windows name index for nonempty reads. Only matching environments need source hashing and the turn-shared project walk.
 * @evidence contracts/performance.md#reuse-equivalent-work It decides whether a failed verdict is replayed instead of repeating a whole-project compile: a pass verdict by its epoch, an unstable one by its recorded environment.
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
    // A pass verdict has no recorded environment to re-confirm against, so the
    // pass that produced it is its whole scope.
    return epoch !== undefined && terminal.epoch === epoch;
  }
  if (!(terminal instanceof TtscUnstableGenerationError)) {
    return false;
  }
  // An unstable generation does have one, and confirming it per delivery is the
  // behaviour its own contract describes, so the pass does not cache that
  // answer. A new pass still grants the fresh attempt the per-pass cache clear
  // used to give it.
  if (
    epoch !== undefined &&
    terminal.validation.cached.deliveryEpoch !== epoch
  ) {
    return false;
  }
  const { result } = terminal.validation.cached;
  return (
    (result.type === "exception" ||
      environmentInputMismatch(
        result.environmentInputs,
        props.compilerEnvironment,
      ) === undefined) &&
    !failedGenerationEnvironmentChanged(terminal.validation, props)
  );
}
