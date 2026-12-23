package linthost

import (
  "strings"
  "testing"
)

// TestUnicornNoTypeofUndefinedDeclinesUnsafeFix verifies the rule still reports
// where the operand cannot stand without its `typeof`, but attaches no autofix,
// so the fix applier leaves the source untouched.
//
// Without typeof, an array would index the unterminated line before, an object
// literal would open a block, and a line break would end the return before its
// value. The rewrite test holds the same operands where they are safe.
//
//  1. Lint a source with an operand of each kind, bound so the global guard does
//     not pre-empt the report.
//  2. Run the disk-backed fix applier.
//  3. Assert findings exist but nothing was rewritten.
//
// @evidence contracts/testing.md#behavioral-verification Exact authored typeof keyword positions require every diagnostic with no automatic fix; assertNoFixSnapshot additionally requires no applied edits and unchanged disk source.
// @evidence contracts/testing.md#independent-expectations ECMAScript's statement grammar and automatic semicolon insertion decide that each operand alone would be read as something else; the authored source is the no-edit oracle.
// @evidence contracts/testing.md#distinguishing-cases An array after an open line, an object literal at a statement start and a returned operand on the next line each require their own diagnostic; the rewrite test fixes an array after a terminated line and a split initializer.
// @evidence contracts/testing.md#execution-ownership TestUnicornNoTypeofUndefinedDeclinesUnsafeFix is a discoverable Go unit host; owning checker-backed engine and disk-backed fix applier operations run its literal fixtures in the shared process without installation, native builds or product children. Local table/helper failures retain the source, expected replacement or option payload identity.
func TestUnicornNoTypeofUndefinedDeclinesUnsafeFix(t *testing.T) {
  source := `declare const items: unknown[];
declare const value: { deep: unknown };

value.deep
typeof [items] === "undefined";
typeof {}.constructor === "undefined";
function read() {
  return typeof
    value.deep === "undefined";
}
`
  _, _, findings := runRuleFindingsSnapshot(t, "unicorn/no-typeof-undefined", source, nil)
  want := map[int]bool{
    strings.Index(source, "typeof [items]"): true,
    strings.Index(source, "typeof {}"):      true,
    strings.Index(source, "typeof\n"):       true,
  }
  if len(findings) != len(want) {
    t.Fatalf("expected every unsafe comparison, got %+v", findings)
  }
  for _, finding := range findings {
    target := source[finding.Pos:finding.End]
    if !want[finding.Pos] || target != "typeof" || len(finding.Fix) != 0 {
      t.Fatalf("expected a distinct authored typeof keyword without an automatic fix, got %q: %+v", target, finding)
    }
    delete(want, finding.Pos)
  }
  assertNoFixSnapshot(t, "unicorn/no-typeof-undefined", source)
}
