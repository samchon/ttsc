package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestFixRegexpPreferDReplacesSpelledOutDigitClass verifies `regexp/prefer-d`
// rewrites every `[0-9]` character class in the literal to `\d`.
//
// In `/\[0-9]/` the bracket is escaped, so there is no class there at all: the
// rule must not report it, and a substring-driven splice would emit `/\\d/`, a
// literal backslash followed by `d`. An escaped bracket inside a real class, as
// in `/[\[0-9]/`, likewise holds no `[0-9]` class. Nor does `/[[0-9]/`, whose
// second bracket is a member of the class (#2960), unless the `v` flag lets
// classes nest.
//
//  1. Fix a literal holding two separate `[0-9]` classes.
//  2. Assert both become `\d`.
//  3. Assert the escaped brackets, the bracket inside of a class, `[0-9a]` and
//     the negated `[^0-9]` report nothing.
//  4. Assert the class nested under `v` is reported.
//
// @evidence contracts/testing.md#behavioral-verification regexp/prefer-d changes both real [0-9] classes to backslash-d and reports nothing for a bracket that opens no class.
// @evidence contracts/testing.md#independent-expectations Literal two-class output preserves the separator and quantifier; by the ECMAScript grammar none of the silent sources contains the exact target [0-9] class, and the v flag alone makes the inner bracket open one.
// @evidence contracts/testing.md#distinguishing-cases Real classes fix, and the bracket lookalikes and extended/negated classes stay silent. The same nested text is silent without the v flag and reported with it.
// @evidence contracts/testing.md#execution-ownership TestFixRegexpPreferDReplacesSpelledOutDigitClass calls assertFixSnapshot for both real classes, assertRuleSkipsSource for the silent sources and the engine for the nested one, in this process.
func TestFixRegexpPreferDReplacesSpelledOutDigitClass(t *testing.T) {
  assertFixSnapshot(
    t,
    "regexp/prefer-d",
    "const value = /[0-9]-[0-9]+/;\nJSON.stringify(value);\n",
    "const value = /\\d-\\d+/;\nJSON.stringify(value);\n",
  )
  assertRuleSkipsSource(
    t,
    "regexp/prefer-d",
    "const value = /\\[0-9]/;\nJSON.stringify(value);\n",
  )
  assertRuleSkipsSource(
    t,
    "regexp/prefer-d",
    "const value = /[\\[0-9]/;\nJSON.stringify(value);\n",
  )
  assertRuleSkipsSource(
    t,
    "regexp/prefer-d",
    "const value = /[0-9a]/;\nJSON.stringify(value);\n",
  )
  assertRuleSkipsSource(
    t,
    "regexp/prefer-d",
    "const value = /[^0-9]/;\nJSON.stringify(value);\n",
  )
  assertRuleSkipsSource(
    t,
    "regexp/prefer-d",
    "const value = /[[0-9]/;\nJSON.stringify(value);\n",
  )
  file := parseTSFile(t, "/virtual/nested.ts", "const value = /[[0-9]a]/v;\nJSON.stringify(value);\n")
  findings := NewEngine(RuleConfig{"regexp/prefer-d": SeverityError}).Run([]*shimast.SourceFile{file}, nil)
  if len(findings) != 1 || findings[0].Rule != "regexp/prefer-d" {
    t.Errorf("a digit class nested under the v flag gives %+v, want one finding", findings)
  }
}
