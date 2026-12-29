import fs from "node:fs";
import path from "node:path";

import { OwnedSynchronousProcess } from "../../../internal/OwnedSynchronousProcess";
import { runHoldingLock } from "../../../internal/runHoldingLock";
import { DirectoryLock } from "../../../system/lock/DirectoryLock";
import { PluginBinaryUse } from "./PluginBinaryUse";
import { pluginBuildLock } from "./pluginBuildLock";
import { waitForPluginBinary } from "./waitForPluginBinary";

/**
 * Build a source plugin while holding an exclusive cross-process lock for its
 * cache key, so concurrent fan-out (parallel suites, a benchmark, a worker
 * pool) shares a successful publication instead of building once per process. A
 * discarded transaction can rebuild under the same content key after a fresh
 * reading; the lock serializes each attempt rather than promising one build for
 * the key's entire lifetime.
 *
 * One contender gets the lock (`pluginBuildLock`), builds and publishes. Every
 * other one polls and reuses the resulting binary. A waiter distinguishes two
 * ways a generation stops blocking:
 *
 * - `released`: the holder gave the key back — it published, or its build threw
 *   and its `finally` freed the key. The waiter simply retries the ordinary
 *   acquisition; nothing is stale and nothing is reported.
 * - `abandoned`: the generation still stands but its owner is provably absent or,
 *   in another process table such as another container, showed no sign of life
 *   while this waiter watched (`LockHolder`). Unknown metadata is inconclusive
 *   regardless of its age. Only an actual abandonment observation permits
 *   retirement of that generation. One monotonic admission budget covers every
 *   retry; expiration throws without retiring a live or inconclusive owner.
 *
 * `DirectoryLock` states why no late step of a former holder or waiter can free
 * the key of a successor. The atomic rename that publishes a binary remains
 * defense in depth.
 *
 * @param props.cacheDir The cache entry of the key; its lock lies beside it.
 * @param props.binaryPath The binary the entry publishes.
 * @param props.lockInfo Names the plugin in messages; `quiet` drops the report
 *   of a reclaimed lock.
 * @param props.validateAdoption Throws when a published binary may not be used.
 * @param props.touch Records the use of the entry.
 * @param props.createEntry Restores an entry removed before acquisition.
 * @param props.build Builds using the supplied capture folder. Check the lease
 *   before publishing to the entry and after any intervening blocking copy.
 * @param props.onReleaseFailure Receives the build's own error, if any, when
 *   the lock could not be released.
 * @param props.wait Waits for the present holder.
 * @param props.write Receives each report.
 * @returns The published binary.
 * @evidence contracts/common.md#principled-implementation After acquisition the holder checks for an existing binary again. Publication and reader registration require the same key directory and current generation. A waiter retires only the generation observed as abandoned.
 * @evidence contracts/common.md#clear-and-simple-design One loop acts on the three outcomes of a wait; acquisition, waiting, reclamation and release keep their own owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An expired budget throws and never steals a live lock; a lost reclamation race is not reported as an abandonment.
 * @evidence contracts/common.md#meaningful-documentation Native prose explains who builds, both ends of a generation and every parameter.
 * @evidence contracts/portability.md#os-neutral-implementation Native paths and bigint device and inode pairs identify directories across ordinary renames. This assumes stable file identifiers and cooperative access between each check and the following filesystem operation.
 * @evidence contracts/performance.md#efficient-algorithms Each turn does a fixed number of lookups besides one acquisition and one wait, whose owners bound their polling.
 * @evidence contracts/performance.md#reuse-equivalent-work A binary the previous holder published is adopted instead of built again, before and after the lock is acquired.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The lock is released after the build on success and failure; a release that fails is reported and its generation left to the lock's own recovery.
 */
export function buildUnderPluginLock(props: {
  cacheDir: string;
  binaryPath: string;
  lockInfo: {
    label: string;
    pluginName: string;
    quiet: boolean;
  };
  validateAdoption: () => void;
  touch: () => void;
  createEntry?: () => void;
  build: (captureDirectory: string, requireLease: () => void) => string;
  onReleaseFailure: (buildFailure: unknown) => void;
  wait?: typeof waitForPluginBinary;
  write?: (text: string) => void;
}): string {
  const { cacheDir, binaryPath, lockInfo } = props;
  const wait = props.wait ?? waitForPluginBinary;
  const write = props.write ?? ((text) => void process.stderr.write(text));
  const lock = pluginBuildLock(cacheDir, props.createEntry);
  const idle = { lastProgressAt: performance.now() };
  for (;;) {
    OwnedSynchronousProcess.checkpoint();
    if (
      PluginBinaryUse.published(binaryPath) &&
      PluginBinaryUse.holds(cacheDir)
    ) {
      props.validateAdoption();
      OwnedSynchronousProcess.checkpoint();
      props.touch();
      return binaryPath;
    }
    const remaining =
      pluginBuildLock.WAIT_MS - (performance.now() - idle.lastProgressAt);
    if (remaining <= 0) {
      throw new Error(
        `ttsc: timed out waiting for ${lockInfo.label} "${lockInfo.pluginName}" ` +
          `at ${lock.directory}; no active generation was retired`,
      );
    }
    // Registration must serialize with the public collector even when its
    // scheduling is caller-managed. A failed ownership primitive cannot
    // safely return a pathname that another collector may remove.
    const held = lock.acquire();
    if (held === "removed") continue;
    if (typeof held === "string") {
      const waited = wait({
        binaryPath,
        lock,
        lockInfo,
        idle,
        timeoutMs: pluginBuildLock.WAIT_MS,
      });
      if (waited.outcome === "published") {
        // Publication is not reader admission: reacquire the key to register
        // this consumer before returning the shared executable pathname.
        OwnedSynchronousProcess.sleep(Math.min(10, remaining));
        continue;
      }
      // Retire only the generation that produced this observation. Losing the
      // rename race means another waiter (or the holder's normal finalizer)
      // already made progress, so do not report a stale result as an
      // abandonment.
      if (waited.outcome === "abandoned") {
        const freed = lock.reclaim(waited.generation);
        // The next turn would only find the same holder again.
        if (freed === "busy")
          throw new Error(
            `ttsc plugin build lock remains held: ${path.join(lock.directory, DirectoryLock.CURRENT)}`,
          );
        if (freed === "retired" && !lockInfo.quiet)
          write(
            `ttsc: reclaiming abandoned ${lockInfo.label} "${lockInfo.pluginName}" ` +
              `cache lock at ${lock.directory}; binary=${binaryPath} (${waited.reason})\n`,
          );
      }
      // "released" needs no repair: the holder freed the key normally (its
      // build published or failed), so retry the ordinary atomic acquisition.
      // Reporting a steal or force-removing the path here would misclassify a
      // routine handoff as abandonment.
      continue;
    }
    let buildFailure: unknown;
    return runHoldingLock(
      () => {
        try {
          OwnedSynchronousProcess.checkpoint();
          // Re-check under the lock: a previous holder may have just published.
          const published = PluginBinaryUse.published(binaryPath);
          // The collector can remove an entry before we take the adjacent
          // lease. Restore it once, then bind both names for this attempt.
          if (!published) props.createEntry?.();
          const entry = fs.lstatSync(cacheDir, { bigint: true });
          const requireLease = (): void => {
            const live = fs.lstatSync(cacheDir, { bigint: true });
            if (
              !live.isDirectory() ||
              live.dev !== entry.dev ||
              live.ino !== entry.ino ||
              !held.owns()
            )
              throw new Error(
                `ttsc: plugin build lost its lease at ${cacheDir}`,
              );
          };
          if (published) {
            props.validateAdoption();
            OwnedSynchronousProcess.checkpoint();
            requireLease();
            PluginBinaryUse.retain(cacheDir);
            props.touch();
            return binaryPath;
          }
          // A build blocks this thread for minutes.
          held.sustain();
          const binary = props.build(
            path.join(held.directory, pluginBuildLock.CAPTURE),
            requireLease,
          );
          OwnedSynchronousProcess.checkpoint();
          requireLease();
          PluginBinaryUse.retain(cacheDir);
          return binary;
        } catch (error) {
          buildFailure = error;
          throw error;
        }
      },
      () => pluginBuildLock.release(lock, held),
      (error) => {
        props.onReleaseFailure(buildFailure);
        write(
          `ttsc: could not finish cleanup for the ${lockInfo.label} "${lockInfo.pluginName}" ` +
            `cache lock at ${lock.directory} (${error instanceof Error ? error.message : String(error)}); ` +
            `unconfirmed ownership or completion may defer later cache work\n`,
        );
      },
    );
  }
}
