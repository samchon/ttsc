package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestFunctionalPatternsTellANameFromExactCode verifies that the functional
// rules refuse an invalid name pattern in a policy and keep exact code.
//
// A policy whose `identifiers` cannot compile selected no declaration, so the
// whole policy was off without a word. `ignoreCodePattern` differs: it also takes
// the code itself, and `state.count++` is code although it is no expression.
//
//  1. Configure a policy with an invalid name, alone and behind a valid one.
//  2. Require a configuration error that names the option.
//  3. Require valid names and exact code to enable their rules.
//
// @evidence contracts/testing.md#behavioral-verification An invalid policy name yields a ConfigError and keeps the rule out of the enabled table, and the accepted options enable their rules.
// @evidence contracts/testing.md#independent-expectations The option documents call an invalid name a configuration error and say that invalid code matches exactly. RE2 has no lookahead and no operand-free repetition.
// @evidence contracts/testing.md#distinguishing-cases Refused names stand beside a plain name, a valid expression and a policy without names, and the same invalid text passes as code.
// @evidence contracts/testing.md#execution-ownership NewEngineWithResolver runs in the Go test process with inline options. No source is parsed and no process starts.
func TestFunctionalPatternsTellANameFromExactCode(t *testing.T) {
  const immutability = "functional/type-declaration-immutability"
  for _, row := range []struct {
    rule, options string
    valid         bool
  }{
    {immutability, `{"rules":[{"identifiers":"^I(?!nput)"}]}`, false},
    {immutability, `{"rules":[{"identifiers":"State"},{"identifiers":["Props","("]}]}`, false},
    {immutability, `{"rules":[{"identifiers":"State"},{"identifiers":["Props","^I.+$"]},{}]}`, true},
    {"functional/immutable-data", `{"ignoreCodePattern":["state.count++","^draft\\."]}`, true},
    {"functional/immutable-data", `{"ignoreIdentifierPattern":["state","count++"]}`, false},
  } {
    engine := NewEngineWithResolver(InlineRuleResolver{
      Rules:   RuleConfig{row.rule: SeverityError},
      Options: RuleOptionsMap{row.rule: json.RawMessage(row.options)},
    })
    err := engine.ConfigError()
    _, enabled := engine.EnabledRules()[row.rule]
    if (err == nil) != row.valid || enabled != row.valid {
      t.Errorf("%s with %s: got error %v, enabled %t", row.rule, row.options, err, enabled)
    }
    if err != nil && !strings.Contains(err.Error(), "must be a valid Go regular expression") {
      t.Errorf("%s with %s: the error %v does not name the cause", row.rule, row.options, err)
    }
  }
}
