import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../internal/LockHolder";
import { LockRecord } from "../../../internal/LockRecord";
import { ProcessIdentity } from "../../../internal/ProcessIdentity";
import { SourceNativeRetirement } from "../../../internal/SourceNativeRetirement";
import { isContendedCandidateRename } from "../../../internal/isContendedCandidateRename";
import type { PluginBuildLockFence } from "./PluginBuildLockFence";
import type { PluginBuildLockObservation } from "./PluginBuildLockObservation";
import { PluginBuildLockOwner } from "./PluginBuildLockOwner";
import { PluginBuildLockProtocol } from "./PluginBuildLockProtocol";

/**
 * Classify the current state of a plugin build lock directory.
 *
 * Occupied v3 observations register this process as a fence holder and confirm
 * the generation before returning. These records move into its tombstone and
 * remain until the observer ended.
 *
 * A v3 holder is abandoned when its process certainly ended, or when it belongs
 * to another process table and this process watched it show no sign of life for
 * long enough (`LockHolder.ended`). A v3 record a machine crash emptied proves
 * that its holder ended (`LockRecord.lost`). A legacy holder shows no signs and
 * is abandoned only once its process is proven gone here.
 *
 * A holder that releases normally closes its file, and may end, once its
 * generation has moved. The end of a holder therefore counts only while its
 * generation still stands after that end was seen.
 *
 * An owner record whose generation is missing or mismatched remains active and
 * inconclusive: another generation's absent PID cannot authorize this one.
 * Unusable owner metadata also remains inconclusive regardless of age. Ordinary
 * v3 publication includes the complete owner record; old legacy builders could
 * continue after best-effort owner publication failed.
 *
 * Unknown or malformed native guards refuse same-key observations. Pending
 * guards preserve active ownership even when the Node holder is absent, so
 * bounded wait cannot turn PID or age into native reclamation authority.
 *
 * @param lockDir The legacy path of the lock.
 * @param observeOutput Whether to report the size of the build's diagnostics.
 * @param now The steady clock in milliseconds that measures a holder's silence.
 * @param look Reads the generation id of a directory.
 * @param identify Reads this process's identity for its observer record, once
 *   the record's directory stands and before the record is written.
 * @evidence contracts/common.md#principled-implementation An observer is registered under a captured generation before owner classification; generation rechecks prevent a replacement from inheriting the captured fence and a normal release from passing for an ended holder, and the fence's reserved retirement destination survives the builder's death.
 * @evidence contracts/common.md#clear-and-simple-design Protocol selection, generation observation and legacy fence capture have separate helpers; the public result distinguishes absence from active and abandoned ownership.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A replaced generation causes re-observation or a released handoff; ambiguous process errors are not interpreted as death, and no record's age ends a holder that can be probed.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs describe observer registration, token retention, both abandonment proofs and inconclusive owner metadata before the tags; private comments explain generation races and legacy record compatibility.
 * @evidence contracts/portability.md#os-neutral-implementation Node filesystem and path APIs carry native access, while the shared process identity distinguishes absent processes from permission failure or another process table.
 * @evidence contracts/performance.md#efficient-algorithms Each observation scans native guards before direct generation paths; it does not scan generation directories; costs include native path resolution and protocol/generation/owner/fence JSON bytes, hostname checks and optional liveness probes. Publication adds candidate writes/rename/recursive cleanup. Failed v3 registration or changing legacy capture can re-enter the synchronous loop, which has no attempt or elapsed-time bound here.
 * @evidence contracts/performance.md#reuse-equivalent-work A module's nonce shares one observer registration across polls of the same generation; liveness and current identity remain freshly observed because they can change between requests.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Candidate records have finally cleanup that can fail, including after publication. Published records remain under the cooperating collector policy until observer absence is proven; distinct generations observed by live/unknown processes have no count or age bound here. Continued pathname churn may retain this synchronous observation without a deadline; it starts no asynchronous task.
 */
export function inspectPluginBuildLock(
  lockDir: string,
  observeOutput: boolean = false,
  now: number = performance.now(),
  look: (directory: string) => string | null = LockRecord.generation,
  identify: () => object = () => ProcessIdentity.of(),
): PluginBuildLockObservation {
  const protocolDir =
    PluginBuildLockProtocol.pluginBuildLockProtocolDir(lockDir);
  SourceNativeRetirement.assertAvailable(protocolDir);
  for (;;) {
    if (PluginBuildLockProtocol.isPluginBuildLockProtocolV3(protocolDir)) {
      const current = inspectV3PluginBuildLock(
        protocolDir,
        observeOutput,
        now,
        look,
        identify,
      );
      if (current.state !== "released") {
        return current;
      }
    }
    const legacy = captureLegacyPluginBuildLockFence(lockDir);
    if (legacy !== null) {
      return inspectLegacyPluginBuildLock(lockDir, legacy);
    }
    if (pluginBuildLockPathMissing(lockDir)) {
      return { state: "released" };
    }
    // The path changed while its legacy fence was being captured. Re-observe
    // the replacement rather than attaching the old state to a new owner.
  }
}

// Each loaded module records one observer per generation. A random process
// incarnation token keeps a reused PID or another worker's module separate.
const PLUGIN_BUILD_LOCK_OBSERVER = crypto.randomBytes(16).toString("hex");

/** Looks at an unreadable generation id before it counts as invalid. */
const UNREADABLE_LOOKS = 20;

function inspectV3PluginBuildLock(
  lockDir: string,
  observeOutput: boolean,
  now: number,
  look: (directory: string) => string | null,
  identify: () => object,
): PluginBuildLockObservation {
  const generationDir = path.join(
    lockDir,
    PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_CURRENT_DIR,
  );
  let generation = look(generationDir);
  for (let attempt = 0; generation === null; ++attempt) {
    if (pluginBuildLockPathMissing(generationDir)) {
      return { state: "released" };
    }
    // Between the two looks the generation can retire and a successor take its
    // place, so only an id that stays unreadable is invalid.
    if (attempt === UNREADABLE_LOOKS)
      throw new Error(
        `ttsc plugin build lock has no valid ${PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_GENERATION_FILE}: ${generationDir}`,
      );
    if (attempt !== 0) PluginBuildLockProtocol.sleepSync(5);
    generation = look(generationDir);
  }
  if (
    !registerPluginBuildLockObserver(
      lockDir,
      generationDir,
      generation,
      identify,
    )
  ) {
    return { state: "released" };
  }
  const fence: PluginBuildLockFence = { protocol: "v3", generation };
  const owner = PluginBuildLockOwner.read(generationDir);
  const outputBytes = observeOutput
    ? observeBuildOutput(generationDir)
    : undefined;
  const lost =
    owner?.generation !== generation && LockRecord.lost(generationDir);
  // Registration, owner and output went through a mutable current pathname. A
  // replacement must not inherit an earlier generation's liveness decision, and
  // a claim that landed in it is collected when this process exits.
  if (look(generationDir) !== generation) {
    return { state: "released" };
  }
  /** Hand out the fence unless a native guard still protects the key. */
  const abandon = (
    label: string,
    reason: string,
  ): PluginBuildLockObservation =>
    SourceNativeRetirement.isProtected(lockDir)
      ? {
          state: "active",
          owner: `${label} with native retirement pending`,
          fence,
        }
      : { state: "abandoned", reason, fence };
  if (lost)
    return abandon(
      "a crashed machine's process",
      "a machine crash emptied its record",
    );
  if (owner !== null) {
    const label = PluginBuildLockOwner.describe(owner);
    if (owner.generation !== generation) {
      return {
        state: "active",
        owner: `${label} with unconfirmed generation metadata`,
        fence,
      };
    }
    const ended = LockHolder.ended({
      lockDir,
      generation,
      owner,
      traces: [
        path.join(
          generationDir,
          PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OWNER_FILE,
        ),
        buildOutputFile(generationDir),
      ],
      now,
    });
    if (ended !== undefined) {
      // The holder may have released since the look above. Its generation leaves
      // before its file is closed (`LockHolder.drop`), so this look decides.
      if (look(generationDir) !== generation) return { state: "released" };
      return abandon(label, `${label} ${ended}`);
    }
    return {
      state: "active",
      owner: label,
      fence,
      ...(outputBytes === undefined ? {} : { outputBytes }),
    };
  }

  // Normal v3 publication includes a complete owner record. Its absence or
  // unreadability is inconclusive, not a creator window that age can expire.
  return {
    state: "active",
    owner: `lock generation with unconfirmed ${PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OWNER_FILE}`,
    fence,
  };
}

/** Observe only the size of the running build's ordinary diagnostics file. */
function observeBuildOutput(generationDir: string): number | undefined {
  try {
    const file = buildOutputFile(generationDir);
    if (!fs.lstatSync(path.dirname(file)).isDirectory()) return undefined;
    const output = fs.lstatSync(file);
    return output.isFile() ? output.size : undefined;
  } catch {
    return undefined;
  }
}

/** Where the running build of a generation writes its diagnostics. */
function buildOutputFile(generationDir: string): string {
  return path.join(
    generationDir,
    PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_CAPTURE_DIR,
    "stderr",
  );
}

/**
 * Publish this process's fence ownership before returning an observation. A
 * claim moves with current into its tombstone. Retirement prevents further
 * claims from entering that old generation, so collection sees a closed set.
 * `false` when the generation is gone. The caller still has to confirm that no
 * successor took its place.
 */
function registerPluginBuildLockObserver(
  protocolDir: string,
  generationDir: string,
  generation: string,
  identify: () => object,
): boolean {
  const observers = path.join(
    generationDir,
    PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OBSERVERS_DIR,
  );
  const observer = path.join(observers, PLUGIN_BUILD_LOCK_OBSERVER);
  try {
    fs.mkdirSync(observers);
  } catch (error) {
    if (PluginBuildLockProtocol.isMissingPathError(error)) return false;
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
  }
  if (!fs.existsSync(observer)) {
    const candidate = path.join(
      protocolDir,
      `observer-candidate-${PLUGIN_BUILD_LOCK_OBSERVER}-${generation}`,
    );
    try {
      try {
        fs.mkdirSync(candidate);
        fs.writeFileSync(
          path.join(
            candidate,
            PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OWNER_FILE,
          ),
          `${JSON.stringify(identify())}\n`,
          { encoding: "utf8", flag: "wx" },
        );
      } catch (error) {
        // The collector removed the unused root together with its own hold.
        if (PluginBuildLockProtocol.isMissingPathError(error)) return false;
        throw error;
      }
      try {
        fs.renameSync(candidate, observer);
      } catch (error) {
        if (PluginBuildLockProtocol.isMissingPathError(error)) return false;
        if (
          !PluginBuildLockProtocol.isRenameDestinationOccupied(error, observer)
        )
          throw error;
      }
    } finally {
      fs.rmSync(candidate, { force: true, recursive: true });
    }
  }
  return true;
}

function inspectLegacyPluginBuildLock(
  lockDir: string,
  legacy: PluginBuildLockProtocol.LegacyPluginBuildLockFence,
): PluginBuildLockObservation {
  const owner = PluginBuildLockOwner.read(lockDir);
  if (owner !== null) {
    const label = PluginBuildLockOwner.describe(owner);
    if (PluginBuildLockOwner.gone(owner)) {
      return {
        state: "abandoned",
        reason: `${label} is no longer running`,
        fence: legacy.fence,
      };
    }
    return {
      state: "active",
      owner: label,
      fence: legacy.fence,
    };
  }

  // Old builders treated owner publication as best effort and could continue
  // working without that file. Directory age cannot prove their task ended.
  return {
    state: "active",
    owner: `legacy lock with unconfirmed ${PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OWNER_FILE}`,
    fence: legacy.fence,
  };
}

function captureLegacyPluginBuildLockFence(
  lockDir: string,
): PluginBuildLockProtocol.LegacyPluginBuildLockFence | null {
  if (PluginBuildLockProtocol.isPluginBuildLockProtocolV3(lockDir)) {
    return null;
  }

  let legacyMtimeMs: number;
  try {
    legacyMtimeMs = fs.statSync(lockDir).mtimeMs;
  } catch (error) {
    if (PluginBuildLockProtocol.isMissingPathError(error)) return null;
    throw error;
  }

  const fenceDir = path.join(
    lockDir,
    PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_LEGACY_FENCE_DIR,
  );
  let captured =
    PluginBuildLockProtocol.readLegacyPluginBuildLockFence(fenceDir);
  if (captured === null) {
    const generation = crypto.randomBytes(16).toString("hex");
    // Keep candidates beside the legacy lock. Creating one inside `lockDir`
    // would advance its mtime before a contender publishes the shared fence;
    // a concurrent contender could then record an old lock as freshly created.
    const candidateDir = `${lockDir}.legacy-candidate-${generation}`;
    try {
      fs.mkdirSync(candidateDir);
      fs.writeFileSync(
        path.join(
          candidateDir,
          PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_LEGACY_FENCE_RECORD,
        ),
        `${JSON.stringify({ generation, legacyMtimeMs })}\n`,
        "utf8",
      );
      try {
        fs.renameSync(candidateDir, fenceDir);
        captured = {
          fence: { protocol: "legacy", generation },
          legacyMtimeMs,
        };
      } catch (error) {
        if (isContendedCandidateRename(error)) {
          captured =
            PluginBuildLockProtocol.readLegacyPluginBuildLockFence(fenceDir);
          // The fence lives inside the legacy lock, so a fence another
          // process recorded and that is gone by now went with a lock that
          // was released or retired meanwhile.
          if (captured === null && !fs.existsSync(fenceDir)) return null;
        } else if (PluginBuildLockProtocol.isMissingPathError(error)) {
          return null;
        } else {
          throw error;
        }
      }
    } catch (error) {
      if (PluginBuildLockProtocol.isMissingPathError(error)) {
        return null;
      }
      throw error;
    } finally {
      fs.rmSync(candidateDir, { force: true, recursive: true });
    }
  }
  if (captured === null) {
    throw new Error(`invalid legacy plugin build lock fence: ${fenceDir}`);
  }

  // A stale observer can resume after the legacy holder released or another
  // process retired the path. Confirm the legacy layout and that a fence stands
  // after publication; v3 ownership is kept in the orthogonal sibling
  // directory. A fence of a later lock makes this one refuse at retirement,
  // which compares the token (`reclaimPluginBuildLock`).
  if (
    PluginBuildLockProtocol.isPluginBuildLockProtocolV3(lockDir) ||
    PluginBuildLockProtocol.readLegacyPluginBuildLockFence(fenceDir) === null
  ) {
    return null;
  }
  return captured;
}

/**
 * Whether a path lookup proves absence. Permission and sharing failures are
 * inconclusive, never evidence of a released or old abandoned generation.
 */
function pluginBuildLockPathMissing(lockDir: string): boolean {
  try {
    fs.statSync(lockDir);
    return false;
  } catch (error) {
    return PluginBuildLockProtocol.isMissingPathError(error);
  }
}
