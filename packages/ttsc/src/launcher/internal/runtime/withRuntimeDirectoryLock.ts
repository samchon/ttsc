import fs from "node:fs";
import path from "node:path";

import { createLockPause } from "../../../internal/createLockPause";
import { resolvePhysicalPath } from "../../../internal/pathIdentity/resolvePhysicalPath";
import { runHoldingLock } from "../../../internal/runHoldingLock";
import { systemTempOutsideProject } from "../../../internal/systemTempOutsideProject";
import { RuntimeFilesystem } from "./RuntimeFilesystem";
import { ttsxLock } from "./ttsxLock";

/**
 * Serialize a runtime-directory claim with `ttsc clean` over the same root.
 *
 * The lock lives beside the runtime root, so clean can remove the root without
 * removing the coordination point. The wait for it ends with an error after
 * `ttsxLock.WAIT_MS`, checked between two attempts. A release may separately
 * wait for another process that reads a record, without a limit of its own. All
 * participants must use the same physical directory.
 *
 * A claim is brief, so its holder shows its signs of life from the event loop.
 * Work that may take minutes, such as deleting a large tree, first calls the
 * function it receives; otherwise a waiter on another process table takes the
 * lock over after two minutes.
 *
 * @param runtimeRoot The runtime directory, in any filesystem spelling.
 * @param work A synchronous claim or clean operation under the lock.
 * @param systemProjectRoots Consumer boundaries when the root is managed system
 *   storage. The actual sibling lock and its mutation paths are requalified
 *   before each attempt, which acquires or reclaims, and before the release.
 * @param sleep Passes the time between two attempts (`createLockPause`).
 * @returns What `work` returned.
 * @evidence contracts/common.md#principled-implementation Resolving the observed physical root selects the cooperative sibling lock; managed callers qualify that root and the exact lock, current and retired paths before each attempt and the release. Work executes only after a returned lease. Recovery frees only the generation that was observed abandoned.
 * @evidence contracts/common.md#clear-and-simple-design One synchronous wrapper coordinates root identity, the wait and the release, and leaves the lock and the precedence of errors to their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A holder that may live is waited for, and an unusable lock is an error at once. Work errors retain precedence through runHoldingLock.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain the sibling coordination point, the limits of both waits and what lasting work must do; parameters identify native root spelling and synchronous work ownership.
 * @evidence contracts/portability.md#os-neutral-implementation The shared filesystem identity resolver selects the native physical root and path constructs its sibling lock; the lock owns the rename behavior of each platform.
 * @evidence contracts/performance.md#efficient-algorithms An attempt costs one private directory with two records and a look at the holder. The shared growing pause oversleeps a release by at most the time already waited. The release looks through the history once.
 *
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Distinct claim and clean effects must serialize but cannot share a completed work result; each caller supplies its own synchronous effect.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources The lease belongs to the invocation and is released or given up after the work. The lock keeps only the history that live processes can still act on.
 */
export function withRuntimeDirectoryLock<T>(
  runtimeRoot: string,
  work: (sustain: () => void) => T,
  systemProjectRoots?: readonly string[],
  sleep?: (milliseconds: number) => void,
): T {
  const physicalRoot = resolvePhysicalPath(path.resolve(runtimeRoot));
  const lock = ttsxLock(`${physicalRoot}.lock`);
  const requireSystemLock = (includeObservers = false) => {
    if (systemProjectRoots === undefined) return;
    if (
      runtimeRoot !== physicalRoot ||
      !fs.lstatSync(runtimeRoot).isDirectory() ||
      RuntimeFilesystem.realpathWitness(runtimeRoot) !== physicalRoot ||
      !systemTempOutsideProject.allowsChild(runtimeRoot, systemProjectRoots)
    )
      throw new Error(
        `ttsx: unsafe system runtime cache directory: ${runtimeRoot}`,
      );
    ttsxLock.canChange(
      lock.directory,
      (candidate) => {
        const entry = fs.lstatSync(candidate, { throwIfNoEntry: false });
        if (
          !systemTempOutsideProject.allowsChild(
            candidate,
            systemProjectRoots,
          ) ||
          (entry !== undefined &&
            (!entry.isDirectory() ||
              RuntimeFilesystem.realpathWitness(candidate) !== candidate))
        )
          throw new Error(`ttsx: unsafe system runtime lock: ${candidate}`);
        return true;
      },
      includeObservers,
    );
  };
  const startedAt = performance.now();
  const pause = createLockPause(sleep);
  for (;;) {
    requireSystemLock();
    const lease = lock.acquire();
    if (lease === "removed") continue;
    if (typeof lease !== "string") {
      return runHoldingLock(
        () => work(lease.sustain),
        () => {
          try {
            requireSystemLock();
          } catch (error) {
            lease.abandon();
            throw error;
          }
          if (!lock.release(lease)) {
            throw new Error(
              `runtime directory lock was not released: ${lock.directory}`,
            );
          }
        },
        (error) => {
          process.emitWarning(
            `runtime directory lock release failed at ${lock.directory}: ${error instanceof Error ? error.message : String(error)}`,
            { code: "TTSC_RUNTIME_DIRECTORY_LOCK_RELEASE" },
          );
        },
      );
    }
    const observed = lock.inspect();
    if (observed.state === "invalid") throw observed.error;
    if (observed.state === "abandoned") {
      requireSystemLock(true);
      lock.reclaim(observed.generation);
    }
    if (performance.now() - startedAt >= ttsxLock.WAIT_MS) {
      throw new Error(
        `runtime directory lock did not become available at ${lock.directory}: ${observed.state === "active" ? observed.owner : "no holder could be observed"}`,
      );
    }
    pause();
  }
}
