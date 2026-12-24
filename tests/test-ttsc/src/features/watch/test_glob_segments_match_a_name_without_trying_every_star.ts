import assert from "node:assert/strict";
import vm from "node:vm";

import { matchesGlobSegment } from "../../../../../packages/ttsc/src/launcher/internal/watch/matchesGlobSegment";

/**
 * Verifies a segment of an include pattern matches the names it describes, and
 * that several stars do not multiply the cost (samchon/ttsc#2621).
 *
 * 1. Names each pattern matches and names it does not, with stars at both ends,
 *    beside each other and before a part that occurs more than once; a question
 *    mark takes one character, also one outside the basic plane; characters
 *    with a meaning in regular expressions and line breaks stand for
 *    themselves.
 * 2. Every pattern of up to four of `a`, `b`, `*` and `?` against every name of up
 *    to four of `a` and `b`, beside a matcher that tries every place.
 * 3. A pattern of many stars against a long name that lacks its last character.
 *
 * @evidence contracts/testing.md#behavioral-verification The production matcher answers for whole names.
 * @evidence contracts/testing.md#independent-expectations The table is written by hand, and the reference follows the definition of each character without remembering anything.
 * @evidence contracts/testing.md#distinguishing-cases Every short pattern meets every short name, so a star given up too early or tried too late has a pair that shows it.
 * @evidence contracts/testing.md#execution-ownership In-process strings only; the long name ends by a timeout instead of holding the suite.
 */
export function test_glob_segments_match_a_name_without_trying_every_star(): void {
  // 1.
  for (const [pattern, matched, refused] of [
    ["*", ["", "a", "a\nb", "\u{1f600}"], []],
    ["*.ts", [".ts", "a.ts", "a.ts.ts"], ["a.tsx", "ats", ""]],
    ["a*", ["a", "ab"], ["", "ba", "A"]],
    ["*ab*ab", ["abab", "ab-ab-ab"], ["ab", "aba", "ababa"]],
    ["a**b", ["ab", "a-b"], ["a", "b"]],
    ["a?c", ["abc", "a\u{1f600}c", "a\nc"], ["ac", "abbc"]],
    ["*?", ["a", "\u{1f600}"], [""]],
    ["??", ["ab", "\u{1f600}\u{1f601}"], ["\u{1f600}", "a"]],
    ["*\u{1f600}?", ["\u{1f601}\u{1f600}a"], ["\u{1f600}", "\u{1f601}a"]],
    ["(a+)[b]*.$", ["(a+)[b].$", "(a+)[b]c.$"], ["aab.$", "(a+)[b]c.."]],
    ["\\*", ["\\", "\\a"], ["*"]],
  ] as const) {
    for (const name of matched)
      assert.equal(matchesGlobSegment(pattern, name), true, pattern + name);
    for (const name of refused)
      assert.equal(matchesGlobSegment(pattern, name), false, pattern + name);
  }

  // 2.
  const names = words(["a", "b"], 4);
  for (const pattern of words(["a", "b", "*", "?"], 4))
    for (const name of names)
      assert.equal(
        matchesGlobSegment(pattern, name),
        describes(pattern, name),
        `${pattern} against ${name}`,
      );

  // 3.
  const run = (): boolean =>
    matchesGlobSegment(`${"*a".repeat(20)}*b`, "a".repeat(20_000));
  assert.equal(
    vm.runInNewContext("run()", { run }, { timeout: 30_000 }),
    false,
  );
}

/** Every text of up to `length` of the given characters. */
function words(characters: readonly string[], length: number): string[] {
  const all = [""];
  for (let start = 0, step = 0; step < length; ++step) {
    const end = all.length;
    for (; start < end; ++start)
      for (const character of characters) all.push(all[start]! + character);
  }
  return all;
}

/** The definition: a star takes nothing, or one character and stays. */
function describes(pattern: string, name: string): boolean {
  if (pattern === "") return name === "";
  if (pattern[0] === "*")
    return (
      describes(pattern.slice(1), name) ||
      (name !== "" && describes(pattern, name.slice(1)))
    );
  return (
    name !== "" &&
    (pattern[0] === "?" || pattern[0] === name[0]) &&
    describes(pattern.slice(1), name.slice(1))
  );
}
