import type { TtscCachedProjectTransform } from "../cache/TtscCachedProjectTransform";

/**
 * Record a report of a generation, and tell whether it is the first one about
 * its subject in this pass. Only the first one is written.
 *
 * Every module of a pass is delivered from one generation, and each delivery
 * finds the same things to report. A new pass reports again, because the
 * warnings of a build belong to what that build says. The caller writes after
 * this call, so a failed write is not tried again.
 *
 * @param epoch The pass, or `undefined` for a host without passes and for a
 *   report that belongs to the generation. Then the generation reports once.
 * @param key What the report is about, for a report with several subjects.
 * @evidence contracts/common.md#principled-implementation The pass and the subjects reported in it are kept together, so a key counts only within its own pass.
 * @evidence contracts/common.md#clear-and-simple-design Three reports ask one question, and each keeps its own text and condition.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Each report has subjects of its own, so none can silence another.
 * @evidence contracts/common.md#meaningful-documentation The prose states why reports repeat, when they come again and what a failed write means.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The key is an opaque text here.
 * @evidence contracts/performance.md#efficient-algorithms One lookup by key, before any text is built.
 * @evidence contracts/performance.md#reuse-equivalent-work A repeated report ends here and formats nothing.
 * @evidence contracts/performance.md#bound-retention-and-release-resources A new pass drops the subjects of the last one, and the generation owns the rest.
 */
export function admitReport(
  cached: Pick<TtscCachedProjectTransform, "reported">,
  report: keyof NonNullable<TtscCachedProjectTransform["reported"]>,
  epoch: number | undefined,
  key = "",
): boolean {
  const reports = (cached.reported ??= {});
  let pass = reports[report];
  if (pass === undefined || pass.epoch !== epoch)
    reports[report] = pass = { epoch, keys: new Set() };
  if (pass.keys.has(key)) return false;
  pass.keys.add(key);
  return true;
}
