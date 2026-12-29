package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestRulesReadAnOptionNameInAnyLetterCase verifies that six rules read an option
// whose name is written in another letter case.
//
// They have always taken `Selector` for `selector`. A refusal would stop a
// configuration that linted, and a silent miss would drop a restriction.
//
//  1. Check a source that each rule reports once with the option.
//  2. Require the report, and the configured text in it, for the changed name.
//  3. Require no report for the same source with an empty list or without the
//     option.
//
// @evidence contracts/testing.md#behavioral-verification Each rule runs over a source, and the case counts its findings and reads the first message.
// @evidence contracts/testing.md#independent-expectations The expected messages are written in the options themselves or name the module of the source.
// @evidence contracts/testing.md#distinguishing-cases Each source stays silent without the option, so a rule that ignored the changed name fails, and one that refused it fails the run.
// @evidence contracts/testing.md#execution-ownership Each source is held in memory and checked by an engine in the Go test process. No process starts.
func TestRulesReadAnOptionNameInAnyLetterCase(t *testing.T) {
  for _, c := range []struct {
    rule    string
    source  string
    options string
    without string
    message string
  }{
    {
      "no-restricted-syntax", `debugger;`,
      `[{"Selector":"DebuggerStatement","Message":"Stop it."}]`, `[]`, "Stop it.",
    },
    {
      "typescript/no-restricted-types", `type Banned = string; let a: Banned;`,
      `{"types":{"Banned":{"Message":"Use a safe type."}}}`, `{"types":{}}`, "Use a safe type.",
    },
    {
      "unicorn/isolated-functions", `declare function mine(fn: () => unknown): void; const a = [1]; mine(() => a.length);`,
      `{"Functions":["mine"]}`, `{}`, "",
    },
    {
      "unicorn/no-unnecessary-polyfills", `require("object-assign");`,
      `{"Targets":{"node":"8"}}`, `{"targets":{"node":"0.12"}}`, "",
    },
    {
      "unicorn/string-content", `const a = "no";`,
      `{"patterns":{"no":{"suggest":"yes","Message":"Say yes."}}}`, `{"patterns":{}}`, "Say yes.",
    },
    {
      "unicorn/template-indent", "const a = mine`\none\n`;",
      `{"Tags":["mine"]}`, `{}`, "",
    },
  } {
    _, _, findings := runRuleFindingsSnapshot(t, c.rule, c.source, json.RawMessage(c.options))
    if len(findings) != 1 || !strings.Contains(findings[0].Message, c.message) {
      t.Errorf("%s with %s reports %+v, want one finding with %q", c.rule, c.options, findings, c.message)
    }
    assertRuleSkipsSourceWithOptions(t, c.rule, c.source, c.without)
  }
}
