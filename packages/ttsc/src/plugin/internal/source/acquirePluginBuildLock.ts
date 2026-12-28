import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { E2ETrace } from "../../../internal/E2ETrace";
import { LockHolder } from "../../../internal/LockHolder";
import { isContendedCandidateRename } from "../../../internal/isContendedCandidateRename";
import { ProcessIdentity } from "../../../system/process/ProcessIdentity";
import type { PluginBuildLockLease } from "./PluginBuildLockLease";
import { PluginBuildLockProtocol } from "./PluginBuildLockProtocol";

/**
 * Atomically acquire the current generation in a v3 coordination directory.
 *
 * A non-empty candidate is renamed to `current`. Directory rename cannot
 * replace a non-empty `current`, so exactly one contender wins without an
 * empty-owner publication window. `null` means admission was unavailable:
 * contention, a missing rename pathname or something in the place of `current`
 * that is no directory can produce it. It does not identify which peer won or
 * prove another producer completed.
 *
 * The caller releases the returned lease in finally after its actual payload
 * callback ends. Its independent completion nonce qualifies that task's marker.
 * The holder shows a first sign of life; a caller whose work may block it for
 * minutes, such as a build, calls `LockHolder.sustain` before that work, so
 * that waiters on another process table do not take the lock from it. The
 * protocol root and retired identities outlive the binary cache entry until
 * nobody can act on them any more (`prunePluginCacheRoot`).
 *
 * Opt-in diagnostics retain the already-observed destination and v3-layout
 * decisions when initialization rename fails. They perform no extra filesystem
 * query and do not classify an unknown layout as a successful peer.
 *
 * @param lockDir The path of the lock without its version.
 * @param prepare Makes the coordination directory exist. The collector may
 *   remove an unused one right after that, which this call answers with
 *   `null`.
 * @param recreate Creates the folder of the lock again when it was removed, at
 *   most three times. Without it that removal is an error. No ownership is
 *   published before, so asking again takes no lock from anybody.
 * @evidence contracts/common.md#principled-implementation Publishing a complete nonempty candidate by directory rename gives one v3 contender ownership; another nonempty current cannot be replaced by that rename.
 * @evidence contracts/common.md#clear-and-simple-design Acquisition owns complete metadata publication and candidate cleanup; the caller owns building and finally release through the returned lease.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A lost publication race returns null; it never force-removes a holder or substitutes uncoordinated success for failed acquisition.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain atomic publication, null and lease cleanup before the tags.
 * @evidence contracts/portability.md#os-neutral-implementation Node paths and directory operations preserve native naming and distinguish rename contention through the platform error adapter.
 * @evidence contracts/performance.md#efficient-algorithms Acquisition is a fixed set of lock operations; it neither scans sibling generations nor enumerates processes. Work includes native path construction/resolution, protocol marker bytes and host/PID/generation JSON construction and writes; initialization and attempt cleanup recursively remove their candidate contents.
 * @evidence contracts/performance.md#reuse-equivalent-work A cache-key lock selects one producer among its consumers; binary identity and under-lock publication rechecking remain the build caller's responsibility, not assumptions made by a matching lock path.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Candidates have finally-based removal, which can fail or override the result. Successful return transfers a winning generation to the caller, whose signs of life end with its retirement; cleanup failure after publication can leave ownership without a returned lease. A root remains for fencing until the collector finds its key unused.
 */
export function acquirePluginBuildLock(
  lockDir: string,
  prepare: (protocolDir: string) => void = ensurePluginBuildLockProtocol,
  recreate?: () => void,
): PluginBuildLockLease | null {
  const protocolDir =
    PluginBuildLockProtocol.pluginBuildLockProtocolDir(lockDir);
  for (let removals = 0; ; ++removals) {
    try {
      prepare(protocolDir);
      break;
    } catch (error) {
      // `ttsc clean` can remove the whole cache at any time (#2853).
      if (
        recreate === undefined ||
        removals === 3 ||
        !PluginBuildLockProtocol.isMissingPathError(error)
      )
        throw error;
      recreate();
    }
  }

  const generation = crypto.randomBytes(16).toString("hex");
  const completionNonce = crypto.randomBytes(16).toString("hex");
  const candidateDir = path.join(protocolDir, `candidate-${generation}`);
  try {
    try {
      fs.mkdirSync(candidateDir);
      fs.writeFileSync(
        path.join(
          candidateDir,
          PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_GENERATION_FILE,
        ),
        `${generation}\n`,
        { encoding: "utf8", flag: "wx" },
      );
      writePluginBuildLockOwner(candidateDir, generation, completionNonce);
    } catch (error) {
      // The collector just removed the unused root this candidate went into.
      // The caller finds the key free and asks again.
      if (PluginBuildLockProtocol.isMissingPathError(error)) return null;
      throw error;
    }
    const currentDir = path.join(
      protocolDir,
      PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_CURRENT_DIR,
    );
    // Windows can replace a file by a renamed directory. POSIX refuses that.
    if (standsForeign(currentDir)) return null;
    try {
      fs.renameSync(candidateDir, currentDir);
    } catch (error) {
      if (
        PluginBuildLockProtocol.isMissingPathError(error) ||
        isContendedCandidateRename(error)
      ) {
        return null;
      }
      throw error;
    }
    LockHolder.hold(protocolDir, generation);
    return { generation, completionNonce };
  } finally {
    // The candidate name contains this process's random generation and can
    // never alias `current` or another contender's candidate.
    fs.rmSync(candidateDir, { force: true, recursive: true });
  }
}

function ensurePluginBuildLockProtocol(protocolDir: string): void {
  if (PluginBuildLockProtocol.isPluginBuildLockProtocolV3(protocolDir)) {
    return;
  }
  // Windows can replace a file by a renamed directory.
  if (standsForeign(protocolDir))
    throw new Error(
      `ttsc plugin build lock is no ordinary directory: ${protocolDir}`,
    );

  const generation = crypto.randomBytes(16).toString("hex");
  const candidateDir = `${protocolDir}.candidate-${generation}`;
  fs.mkdirSync(candidateDir);
  try {
    fs.mkdirSync(
      path.join(
        candidateDir,
        PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_RETIRED_DIR,
      ),
    );
    fs.writeFileSync(
      path.join(
        candidateDir,
        PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_PROTOCOL_FILE,
      ),
      PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_PROTOCOL,
      { encoding: "utf8", flag: "wx" },
    );
    try {
      fs.renameSync(candidateDir, protocolDir);
    } catch (error) {
      const occupied = PluginBuildLockProtocol.isRenameDestinationOccupied(
        error,
        protocolDir,
      );
      // Preserve the original short-circuit: a missing destination does not
      // acquire a new layout observation just for diagnostics.
      const recognized =
        occupied &&
        PluginBuildLockProtocol.isPluginBuildLockProtocolV3(protocolDir);
      if (process.env.TTSC_E2E_TRACE) {
        try {
          E2ETrace.capabilityResolution(
            "plugin-build-lock-protocol-rename-refused",
            {
              protocolDir,
              candidateDir,
              destinationOccupied: occupied,
              protocolV3: occupied ? recognized : null,
              outcome: recognized ? "peer-initialized" : "rethrow",
              errorName: error instanceof Error ? error.name : null,
              errorMessage: error instanceof Error ? error.message : null,
              errorCode:
                typeof error === "object" &&
                error !== null &&
                "code" in error &&
                typeof error.code === "string"
                  ? error.code
                  : null,
              errorErrno:
                typeof error === "object" &&
                error !== null &&
                "errno" in error &&
                typeof error.errno === "number"
                  ? error.errno
                  : null,
            },
          );
        } catch {
          // Diagnostics cannot replace either peer acceptance or this error.
        }
      }
      if (recognized) return;
      throw error;
    }
  } finally {
    fs.rmSync(candidateDir, { force: true, recursive: true });
  }
}

/** Whether a file, a link or anything else but a directory stands at a place. */
function standsForeign(place: string): boolean {
  return (
    fs.lstatSync(place, { throwIfNoEntry: false })?.isDirectory() === false
  );
}

function writePluginBuildLockOwner(
  generationDir: string,
  generation: string,
  completionNonce: string,
): void {
  fs.writeFileSync(
    path.join(
      generationDir,
      PluginBuildLockProtocol.PLUGIN_BUILD_LOCK_OWNER_FILE,
    ),
    `${JSON.stringify(
      {
        generation,
        completionNonce,
        ...ProcessIdentity.of(),
        ...LockHolder.RECORD,
        startedAt: new Date().toISOString(),
      },
      null,
      2,
    )}\n`,
    "utf8",
  );
}
