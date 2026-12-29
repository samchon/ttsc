import fs from "node:fs";
import path from "node:path";

import { LockRecord } from "../../../internal/LockRecord";
import { OwnedSynchronousProcess } from "../../../internal/OwnedSynchronousProcess";
import { DirectoryLock } from "../../../system/lock/DirectoryLock";
import { PluginBinaryUse } from "./PluginBinaryUse";
import type { PluginBinaryWaitResult } from "./PluginBinaryWaitResult";
import { formatDuration } from "./formatDuration";
import { pluginBuildLock } from "./pluginBuildLock";

/**
 * Poll for binary pathname publication using a monotonic idle budget.
 * `timeoutMs` is checked between observations, not a hard wall-clock limit: a
 * look at the lock can retry internally and native calls can block. New bytes
 * in the current generation's Go diagnostics extend the budget. The same
 * generation remaining alive without output does not extend it.
 *
 * The holder is looked at even when the binary is published. The caller needs
 * the key to register itself as a reader. A holder that ended after the
 * publication frees the key only through that look.
 *
 * Normal release requests reacquisition and an abandoned owner carries the
 * exact observed generation. Expiring the monotonic wait budget throws; it
 * never retires a live or inconclusive owner while its payload task may still
 * run. An opted-in synchronous owner can cancel observation or interrupt a
 * polling sleep; cancellation never retires the holder's generation.
 *
 * @param opts The binary, its lock and the idle budget.
 * @param time The monotonic clock and the sleep between two polls. A test
 *   supplies its own to pass a budget without waiting for it.
 * @param report Receives each status line of a wait that is not quiet.
 * @throws When the budget is spent, or when the lock cannot be used.
 * @evidence contracts/common.md#principled-implementation Polling looks for the publication and rechecks it after an observed release; actual abandoned-owner observations retain their exact generation, while budget expiry fails without revoking a possibly active payload task.
 * @evidence contracts/common.md#clear-and-simple-design The loop separates release, retirement, publication and periodic status reporting; the lock tells who holds it, one helper reads the diagnostics of that generation, and the caller shares the idle budget across admission loops.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Budget expiry throws instead of retiring a live-looking generation and compensating for concurrent callbacks; status output never substitutes for ownership evidence.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs describe monotonic wait units, distinct results and timeout failure without retirement; owner-aware diagnostics identify the actual contended key.
 * @evidence contracts/portability.md#os-neutral-implementation Node filesystem existence and the shared lock implement native observations; waiting uses platform-neutral shared-memory sleep.
 * @evidence contracts/performance.md#efficient-algorithms Each outer iteration observes the binary pathname, looks at the lock once and reads the size of one diagnostics file. A look costs a few small reads and possible internal retries, and it writes nothing. Sleeps separate active polls; diagnostic formatting/output is throttled independently and scales with supplied labels/paths. A clock sample taken before inspection is not a hard bound on its duration.
 * @evidence contracts/performance.md#reuse-equivalent-work The waiter adopts an already-published binary instead of compiling the key again; only an observed released generation triggers ordinary reacquisition.
 *
 * @evidence contracts/performance.md#bound-retention-and-release-resources Scoped cancellation ends this waiter without retiring the builder. Waiting leaves no record in the lock. Returned outcomes, cancellation checkpoints or observed budget expiry end the outer wait; internal inspection/native calls can delay that boundary without an overall deadline. No asynchronous timer is installed.
 */
export function waitForPluginBinary(
  opts: {
    binaryPath: string;
    lock: Pick<DirectoryLock, "directory" | "inspect">;
    lockInfo: {
      label: string;
      pluginName: string;
      quiet: boolean;
    };
    timeoutMs: number;
    idle?: {
      lastProgressAt: number;
      generation?: string;
      outputBytes?: number;
    };
  },
  time: {
    now: () => number;
    sleep: (milliseconds: number) => void;
  } = MONOTONIC_TIME,
  report: (line: string) => void = (line) => {
    process.stderr.write(line);
  },
): PluginBinaryWaitResult {
  const { directory } = opts.lock;
  const startedAt = time.now();
  const idle = opts.idle ?? { lastProgressAt: startedAt };
  let nextStatusAt = startedAt + PLUGIN_BUILD_LOCK_STATUS_MS;
  for (;;) {
    OwnedSynchronousProcess.checkpoint();
    const published = PluginBinaryUse.published(opts.binaryPath);
    const seen = opts.lock.inspect();
    OwnedSynchronousProcess.checkpoint();
    if (seen.state === "invalid") throw seen.error;
    if (seen.state === "released") {
      // The holder retired its generation between the binary check above and
      // this observation. That is a normal release, not abandonment: prefer the
      // binary when it landed inside that window, otherwise hand the free key
      // back to the caller.
      return PluginBinaryUse.published(opts.binaryPath)
        ? { outcome: "published" }
        : { outcome: "released" };
    }
    if (seen.state === "abandoned") {
      return {
        outcome: "abandoned",
        reason: seen.reason,
        generation: seen.generation,
      };
    }
    // The holder lives and frees the key soon.
    if (published) return { outcome: "published" };
    const outputBytes = observeBuildOutput(directory, seen.generation);
    const clock = time.now();
    if (seen.generation !== idle.generation) {
      idle.generation = seen.generation;
      idle.outputBytes = outputBytes;
    } else if (
      outputBytes !== undefined &&
      outputBytes > (idle.outputBytes ?? 0)
    ) {
      idle.outputBytes = outputBytes;
      idle.lastProgressAt = clock;
    }
    if (clock - idle.lastProgressAt >= opts.timeoutMs) {
      throw new Error(
        `ttsc: timed out after ${formatDuration(clock - idle.lastProgressAt)} waiting for ` +
          `${opts.lockInfo.label} "${opts.lockInfo.pluginName}" at ${directory}; ` +
          `${seen.owner} may still be running`,
      );
    }
    if (!opts.lockInfo.quiet && clock >= nextStatusAt) {
      report(
        describePluginLockWait({
          binaryPath: opts.binaryPath,
          elapsedMs: clock - startedAt,
          lockDir: directory,
          lockInfo: opts.lockInfo,
          owner: seen.owner,
        }),
      );
      nextStatusAt = clock + PLUGIN_BUILD_LOCK_STATUS_MS;
    }
    time.sleep(
      Math.min(
        pluginBuildLock.POLL_MS,
        Math.max(0, opts.timeoutMs - (time.now() - idle.lastProgressAt)),
      ),
    );
  }
}

/**
 * Size of the diagnostics that the build of `generation` has written so far.
 * They count only while its own owner record stands beside them, and only as an
 * ordinary file in an ordinary folder.
 */
function observeBuildOutput(
  lockDir: string,
  generation: string | undefined,
): number | undefined {
  const current = path.join(lockDir, DirectoryLock.CURRENT);
  const capture = path.join(current, pluginBuildLock.CAPTURE);
  try {
    if (!fs.lstatSync(capture).isDirectory()) return undefined;
    const output = fs.lstatSync(path.join(capture, "stderr"));
    return output.isFile() &&
      generation !== undefined &&
      LockRecord.owner(current)?.generation === generation
      ? output.size
      : undefined;
  } catch {
    return undefined;
  }
}

const MONOTONIC_TIME = {
  now: () => performance.now(),
  sleep: (milliseconds: number) => OwnedSynchronousProcess.sleep(milliseconds),
};

const PLUGIN_BUILD_LOCK_STATUS_MS = 30_000;

function describePluginLockWait(opts: {
  binaryPath: string;
  elapsedMs: number;
  lockDir: string;
  lockInfo: {
    label: string;
    pluginName: string;
    quiet: boolean;
  };
  owner: string;
}): string {
  return (
    `ttsc: waiting for ${opts.lockInfo.label} "${opts.lockInfo.pluginName}" ` +
    `cache lock after ${formatDuration(opts.elapsedMs)}; ` +
    `lock=${opts.lockDir}; binary=${opts.binaryPath}; owner=${opts.owner}\n`
  );
}
