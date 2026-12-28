package linthost

import (
  "encoding/json"
  "testing"
)

// TestNoRestrictedImportsReadsAModuleFormWithoutItsModule verifies that a
// declaration whose module is not typed yet gives no finding, and that the rule
// still reports the same declaration once it names a restricted module.
//
// The parser gives `export * from` a module without a text. The rule reads the
// source up to the module to find the `*`, which panicked while such a module had
// no range.
//
//  1. Restrict one name of a module and a pattern of others.
//  2. Lint each form that has no module yet, with and without space behind it.
//  3. Lint each form with the module, and require the range of its star.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the rule over each parsed text, and the helper refuses a panic of the rule as an engine failure.
// @evidence contracts/testing.md#independent-expectations A declaration without a module names no restricted one. The marked ranges are read off the authored texts.
// @evidence contracts/testing.md#distinguishing-cases The empty module stands at the end of the text, behind space, in front of a semicolon and in front of another statement. The finished forms show that the options reach the rule. Whole forms with other names belong to TestNoRestrictedImportsMatchesSourceNamesAndReportsExactSpecifierRanges.
// @evidence contracts/testing.md#execution-ownership The texts are parsed and linted in this Go process without a Program.
func TestNoRestrictedImportsReadsAModuleFormWithoutItsModule(t *testing.T) {
  options := json.RawMessage(`{"paths":[{"name":"fs","importNames":["readFile"]}],"patterns":["fs/*"]}`)
  for _, c := range []struct {
    source string
    want   []string
  }{
    {source: "export * from"},
    {source: "export * from  \n"},
    {source: "export * from ;\n"},
    {source: "export * from\nconst x = 1;\n"},
    {source: "export * as ns from "},
    {source: "export { readFile } from "},
    {source: "import * as ns from "},
    {source: "import { readFile } from "},
    {source: "export * from \"fs\"", want: []string{"*"}},
    {source: "export * as ns from \"fs\"", want: []string{"*"}},
    {source: "export { readFile } from \"fs\"", want: []string{"readFile"}},
    {source: "import * as ns from \"fs\"", want: []string{"* as ns"}},
    {source: "import { readFile } from \"fs\"", want: []string{"readFile"}},
  } {
    t.Run(c.source, func(t *testing.T) {
      assertNoRestrictedImportsTargets(t, runNoRestrictedImports(t, c.source, options), c.want...)
    })
  }
}
