import assert from "node:assert/strict";

import { hasWatchMemberAliases } from "../../../../../packages/ttsc/src/launcher/internal/watch/hasWatchMemberAliases";

/**
 * Verifies that dropping an input cannot strand its spelling on a shared key
 * when another owner remains (#3210).
 *
 * 1. Let either a pinned path or a compiler input win one folded key.
 * 2. Give two listed spellings the same key and try both winners.
 * 3. Keep identical spellings and case-sensitive siblings incremental.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the decision that guards incremental revision using the maps at the end of full selection.
 * @evidence contracts/testing.md#independent-expectations Removing a folded winner can uncover a distinct spelling. Removing a sole owner or one identical spelling cannot.
 * @evidence contracts/testing.md#distinguishing-cases Checking only the final winner misses the earlier config. Rejecting every pinned key needlessly rejects an exact match.
 * @evidence contracts/testing.md#execution-ownership Each case owns its mappings and supplies the case policy through authored keys.
 */
export function test_watch_member_aliases_account_for_both_pinned_and_listed_spellings(): void {
  const config = "tsconfig.json";
  const input = "TsConfig.json";
  const pinned = new Map([["folded", config]]);
  const listed = new Map([[input, "folded"]]);
  const winner = new Map([["folded", input]]);
  assert.equal(
    hasWatchMemberAliases(listed, winner, pinned),
    true,
    "missed a pinned spelling hidden by the compiler",
  );
  assert.equal(hasWatchMemberAliases(listed, pinned, new Map()), true);
  assert.equal(hasWatchMemberAliases(listed, winner, winner), false);
  assert.equal(hasWatchMemberAliases(new Map(), pinned, pinned), false);

  const both = new Map(listed);
  both.set(config, "folded");
  for (const files of [pinned, winner])
    assert.equal(hasWatchMemberAliases(both, files, new Map()), true);

  const distinct = new Map([
    [input, input],
    [config, config],
  ]);
  assert.equal(hasWatchMemberAliases(distinct, distinct, distinct), false);
}
