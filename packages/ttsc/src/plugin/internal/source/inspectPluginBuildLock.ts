import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { LockHolder } from "../../../internal/LockHolder";
import { LockRecord } from "../../../internal/LockRecord";
import { ProcessIdentity } from "../../../system/process/ProcessIdentity";
import type { PluginBuildLockFence } from "./PluginBuildLockFence";
import type { PluginBuildLockObservation } from "./PluginBuildLockObservation";
import { PluginBuildLockOwner } from "./PluginBuildLockOwner";
import { PluginBuildLockProtocol } from "./PluginBuildLockProtocol";

/**
 * Classify the current state of a plugin build lock directory.
 *
 * A look at a held lock registers this process as a fence holder and confirms
 * the generation before returning. These records move into its tombstone and
 * remain until the observer ended.
 *
 * A holder is abandoned when its process certainly ended, or when it belongs to
 * another process table and this process watched it show no sign of life for
 * long enough (`LockHolder.ended`). A record a machine crash emptied proves
 * that its holder ended (`LockRecord.lost`).
 *
 * A holder that releases normally closes its file, and may end, once its
 * generation has moved. The end of a holder therefore counts only while its
 * generation still stands after that end was seen.
 *
 * An owner record whose generation is missing or mismatched remains active and
 * inconclusive: another generation's absent PID cannot authorize this one.
 * Unusable owner metadata also remains inconclusive regardless of age.
 *
 * A Go build may outlive its holder. Besides Go's own cache, which any number
 * of builds share, it writes only into its own temporary folder and the output
 * files it was started with, so it cannot touch what a successor builds.
 *
 * @param lockDir The path of the lock without its version.
 * @param observeOutput Whether to report the size of the build's diagnostics.
 * @param now The steady clock in milliseconds that measures a holder's silence.
 * @param look Reads the generation id of a directory.
 * @param identify Reads this process's identity for its observer record, once
 *   the record's directory stands and before the record is written.
 * @evidence contracts/common.md#principled-implementation An observer is registered under a captured generation before owner classification; generation rechecks prevent a replacement from inheriting the captured fence and a normal release from passing for an ended holder, and the fence's reserved retirement destination survives the builder's death.
 * @evidence contracts/common.md#clear-and-simple-design Recognition of the layout, observer registration and the size of the output have separate helpers; the public result distinguishes absence from active and abandoned ownership.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A replaced generation causes a released handoff; ambiguous process errors are not interpreted as death, and no record's age ends a holder that can be probed.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs describe observer registration, token retention, both abandonment proofs and inconclusive owner metadata before the tags; private comments explain generation races.
 * @evidence contracts/portability.md#os-neutral-implementation Node filesystem and path APIs carry native access, while the shared process identity distinguishes absent processes from permission failure or another process table.
 * @evidence contracts/performance.md#efficient-algorithms Each observation reads direct generation paths and does not scan generation directories; costs include native path resolution and protocol/generation/owner/fence JSON bytes, hostname checks and optional liveness probes. Publication adds candidate writes/rename/recursive cleanup. Each call looks once, so the caller's budget bounds the looks.
 * @evidence contracts/performance.md#reuse-equivalent-work A module's nonce shares one observer registration across polls of the same generation; liveness and current identity remain freshly observed because they can change between requests.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Candidate records have finally cleanup that can fail, including after publication. Published records remain under the cooperating collector policy until observer absence is proven; distinct generations observed by live/unknown processes have no count or age bound here. It starts no asynchronous task.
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
  return PluginBuildLockProtocol.isPluginBuildLockProtocolV3(protocolDir)
    ? inspectV3PluginBuildLock(
        protocolDir,
        observeOutput,
        now,
        look,
        identify,
      )
    : { state: "released" };
}

// Each loaded module records one observer per generation. A random process
// incarnation token keeps a reused PID or another worker's module separate.
const PLUGIN_BUILD_LOCK_OBSERVER = crypto.randomBytes(16).toString("hex");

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
  const generation = PluginBuildLockProtocol.readCurrentGeneration(
    generationDir,
    look,
  );
  if (generation === null) return { state: "released" };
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
  const fence: PluginBuildLockFence = { generation };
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
  if (lost)
    return {
      state: "abandoned",
      reason: "a machine crash emptied its record",
      fence,
    };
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
      return { state: "abandoned", reason: `${label} ${ended}`, fence };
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
      fs.mkdirSync(candidate);
      fs.writeFileSync(
        path.join(
          candidate,
          PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OWNER_FILE,
        ),
        `${JSON.stringify(identify())}\n`,
        { encoding: "utf8", flag: "wx" },
      );
      // Only this module uses the name, and it works synchronously.
      fs.renameSync(candidate, observer);
    } catch (error) {
      // The holder moved its generation, or the collector removed the unused
      // root together with its own hold.
      if (PluginBuildLockProtocol.isMissingPathError(error)) return false;
      throw error;
    } finally {
      fs.rmSync(candidate, { force: true, recursive: true });
    }
  }
  return true;
}
