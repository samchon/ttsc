/**
 * Say why one outcome contradicts the plan of skips, or nothing if it does not.
 *
 * The TypeScript runner and `config/go-test-report.mjs` both ask here, so a
 * skip needs the same entry of `unitPopulation` in either language.
 *
 * @param skips The plan, by test name.
 * @param name The test.
 * @param skipped Whether it skipped instead of running.
 * @param platform The system it ran on.
 * @evidence contracts/common.md#principled-implementation An outcome is right only when the plan and the runner agree on it, so a skip the plan lacks and a planned skip that ran are both refused.
 * @evidence contracts/common.md#clear-and-simple-design The rule has one owner; each runner only reads outcomes and prints.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No skip is accepted for its reason alone.
 * @evidence contracts/common.md#meaningful-documentation States who asks and what the answer means.
 * @evidence contracts/portability.md#os-neutral-implementation The platform is a value of the caller, so the rule is the same on every system.
 * @evidence contracts/performance.md#efficient-algorithms One lookup by name.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Every outcome is judged once; there is nothing to share.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept.
 */
export function judgeUnitSkip(
  skips: Readonly<Record<string, readonly NodeJS.Platform[]>>,
  name: string,
  skipped: boolean,
  platform: NodeJS.Platform,
): string | undefined {
  const expected = skips[name]?.includes(platform) ?? false;
  if (expected === skipped) return undefined;
  return expected
    ? `${name} ran on ${platform}, where unitPopulation expects it to skip`
    : `${name} skipped on ${platform}, where it must run`;
}
