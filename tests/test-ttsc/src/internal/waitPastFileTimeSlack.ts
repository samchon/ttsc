import { createRequire } from "node:module";
import path from "node:path";

import type * as Plan from "../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent";
import { nextFilesystemTick } from "../../../utils/src/internal/nextFilesystemTick";

const require = createRequire(import.meta.url);

// The instance the watch sources require, whose exports they look up per call.
const plan =
  require("../../../../packages/ttsc/src/launcher/internal/watch/planCompilerDirectoryWatchEvent") as {
    -readonly [Name in keyof typeof Plan]: (typeof Plan)[Name];
  };

// The pool preloaded this very module.
const guard =
  require("../../../utils/src/internal/installUnitProcessGuard.cjs") as {
    undoAfterCase(undo: () => void): void;
  };

/** The first file time after the last settled write, and when it was reached. */
let settled: { at: number; stamp: number } | undefined;

/**
 * Settle every write made so far: a read that starts from now on takes it for
 * written before the read.
 *
 * The watch grants a file time the slack of its granularity
 * (samchon/ttsc#2018), so a fixture written just before the first listing looks
 * edited after it for about 100 ms, or for two seconds where its time shows
 * whole seconds. A case that sat those out on every platform it plays waited
 * for seconds. The slack stands for a clock the product cannot ask. This helper
 * asks it: once the filesystem's own clock has left the writes, their order
 * before a later read is a fact, and the product's comparison is told so. Every
 * other time, one written later or set by the case included, keeps the rule.
 *
 * The fact belongs to the writes of this case. The next case of the worker may
 * name a time just before the present one, so it gets the rule alone.
 *
 * @param root The fixture, whose parent directory lies on the same device.
 */
export async function waitPastFileTimeSlack(root: string): Promise<void> {
  if (settled === undefined) install();
  const stamp = nextFilesystemTick(path.dirname(root));
  settled = { at: Date.now(), stamp: Number(stamp / 1_000n) / 1_000 };
}

function install(): void {
  const { changedBeforeRead, planCompilerDirectoryWatchEvent } = plan;
  guard.undoAfterCase(() => {
    Object.assign(plan, { changedBeforeRead, planCompilerDirectoryWatchEvent });
    settled = undefined;
  });
  const before = (changedAt: number | undefined, since: number): boolean =>
    changedAt !== undefined &&
    settled !== undefined &&
    changedAt < settled.stamp &&
    since >= settled.at;
  plan.changedBeforeRead = (changedAt, since, fine) =>
    before(changedAt, since) || changedBeforeRead(changedAt, since, fine);
  // The plan compares by its own reference to the rule.
  plan.planCompilerDirectoryWatchEvent = (input) => {
    const { contentChangedAt } = input;
    if (contentChangedAt === undefined)
      return planCompilerDirectoryWatchEvent(input);
    // Share the planner's observation without forcing a read on a tracked hit.
    let start = input.readSince;
    const readSince = (): number | undefined => {
      if (typeof start === "function") start = start();
      return start;
    };
    return planCompilerDirectoryWatchEvent({
      ...input,
      readSince,
      contentChangedAt: (location) => {
        const changedAt = contentChangedAt(location);
        const since = readSince();
        return since !== undefined && before(changedAt, since)
          ? -Infinity
          : changedAt;
      },
    });
  };
}
