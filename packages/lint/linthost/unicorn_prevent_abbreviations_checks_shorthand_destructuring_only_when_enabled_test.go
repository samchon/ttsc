package linthost

import (
  "testing"
)

// TestUnicornPreventAbbreviationsChecksShorthandDestructuringOnlyWhenEnabled
// verifies that a shorthand destructuring is checked only with
// `checkShorthandProperties`.
//
// The name comes from the object there, so the default leaves it. With the
// option on the key has to survive the rename.
//
//  1. Lint `const { err } = source` under the defaults and require silence.
//  2. Fix it with the option on.
//  3. Require `{ err: error }` in the authored output.
//
// @evidence contracts/testing.md#behavioral-verification The engine/fixer checks clean default destructuring and the authored enabled rewrite.
// @evidence contracts/testing.md#independent-expectations The public shorthand-property opt-in independently allows expansion while preserving the original property key.
// @evidence contracts/testing.md#distinguishing-cases The default shorthand err is clean; enabled mode produces err:error and updates the reference.
// @evidence contracts/testing.md#execution-ownership TestUnicornPreventAbbreviationsChecksShorthandDestructuringOnlyWhenEnabled owns its explicit variants and named subcases where present as a discoverable Go unit entry; Checker-backed rule snapshots and actual disk fix application run in the shared Go process with isolated authored fixture files; no installed consumer, native producer or product child host runs.
func TestUnicornPreventAbbreviationsChecksShorthandDestructuringOnlyWhenEnabled(t *testing.T) {
  source := "declare const source: { err: Error };\nconst { err } = source;\nconsole.error(err);\n"
  assertRuleSkipsSource(t, unicornPreventAbbreviationsRuleName, source)
  assertFixSnapshotWithOptions(
    t,
    unicornPreventAbbreviationsRuleName,
    source,
    `{"checkShorthandProperties":true}`,
    "declare const source: { err: Error };\nconst { err: error } = source;\nconsole.error(error);\n",
  )
}
