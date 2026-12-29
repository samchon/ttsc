package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestRulesThatOnlyReportTakeNoOptions verifies which rules leave the source to
// the author: they report, change nothing and have no option.
//
// These rules once got the options and the fixes of their upstream beside its
// reports. `ttsc fix` then rewrote code that 0.41.2 had only reported, which
// nobody had asked for.
//
//  1. Run each rule on a source that upstream would fix or suggest a change for.
//  2. Require a finding without a fix and without a suggestion.
//  3. Configure the option of upstream, or an empty object where it has none, and
//     require that the engine refuses it.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs each registered rule, and the edits of its findings and the answer to its options are read.
// @evidence contracts/testing.md#independent-expectations Release 0.41.2 reports by these rules alone, and refuses any option for them.
// @evidence contracts/testing.md#distinguishing-cases Every source has the plainest form that upstream rewrites, so that a withheld fix cannot pass for an absent one.
// @evidence contracts/testing.md#execution-ownership Each row checks one text in the lint Go process, and only the typed rules load a Program that exists in memory.
func TestRulesThatOnlyReportTakeNoOptions(t *testing.T) {
  for _, row := range []struct{ rule, source, options string }{
    {"no-invalid-this", "function f() { this.a; }", `{"capIsConstructor":false}`},
    {"typescript/consistent-generic-constructors", "const a: Map<string, number> = new Map();", `"type-annotation"`},
    {"typescript/no-confusing-void-expression", "declare function v(): void; () => v(); function f() { return v(); }", `{"ignoreArrowShorthand":true}`},
    {"typescript/no-misused-spread", "declare const m: Map<string, 1>, p: Promise<1>; ({ ...m }); ({ ...p });", `{"allow":["Map"]}`},
    {"unicorn/catch-error-name", "try {} catch (err) { f(err); }", `{"name":"exception"}`},
    {"unicorn/consistent-assert", "import assert from 'node:assert'; assert(a);", `{}`},
    {"unicorn/explicit-length-check", "if (a.length) {} b = a.length && c;", `{"non-zero":"not-equal"}`},
    {"unicorn/numeric-separators-style", "a = 1234567;", `{"onlyIfContainsSeparator":true}`},
    {"unicorn/prefer-export-from", "import { a } from 'b'; export { a };", `{"ignoreUsedVariables":true}`},
    {"unicorn/prefer-spread", "a = Array.from(b); a = b.concat([1]); a = b.concat(c); a = b.slice(); a = 'b'.split('');", `{}`},
    {"unicorn/prefer-string-replace-all", "a.replace(/b/g, c); a.replaceAll(/b/g, c);", `{}`},
  } {
    assertReportOnlySnapshot(t, row.rule, row.source)
    if _, err := newRuleSnapshotEngine(row.rule, json.RawMessage(row.options)); err == nil || !strings.Contains(err.Error(), "rule does not accept options") {
      t.Errorf("%s with %s gives the error %v, want a refusal", row.rule, row.options, err)
    }
  }

  // This one has the option `strategy`, and it changes nothing either.
  assertReportOnlySnapshot(t, "unicorn/no-instanceof-builtins", "b = a instanceof Array; b = a instanceof Function; b = a instanceof String;")
}
