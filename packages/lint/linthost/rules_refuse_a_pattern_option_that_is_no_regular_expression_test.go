package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestRulesRefuseAPatternOptionThatIsNoRegularExpression verifies that a rule
// whose option holds a regular expression refuses one that Go cannot compile.
//
// Such a pattern was dropped without a word: `break(?!s)` is valid in
// JavaScript, and the rule went on with its default marker, or with none.
//
//  1. Build an engine for each rule with a lookahead, a broken pattern, a number
//     and a valid pattern.
//  2. Require a configuration error that names the option, and no dispatch, for
//     the first three.
//  3. Require the valid pattern to enable the rule.
//  4. Require the shared validation to judge every pattern of an array.
//
// @evidence contracts/testing.md#behavioral-verification An invalid pattern yields a ConfigError that names the option and keeps the rule out of the enabled table, and a valid one enables the rule.
// @evidence contracts/testing.md#independent-expectations The option names come from the public option types, and the lookahead is refused because RE2 documents that it has none.
// @evidence contracts/testing.md#distinguishing-cases A valid pattern, a missing option, a null and a valid array pass beside the refused lookahead, open group, number and last array element.
// @evidence contracts/testing.md#execution-ownership NewEngineWithResolver runs in the Go test process with inline options. No source is parsed and no process starts.
func TestRulesRefuseAPatternOptionThatIsNoRegularExpression(t *testing.T) {
  build := func(rule, option, value string) *Engine {
    return NewEngineWithResolver(InlineRuleResolver{
      Rules:   RuleConfig{rule: SeverityError},
      Options: RuleOptionsMap{rule: json.RawMessage(`{"` + option + `":` + value + `}`)},
    })
  }
  for rule, option := range map[string]string{
    "default-case":                           "commentPattern",
    "no-fallthrough":                         "commentPattern",
    "typescript/switch-exhaustiveness-check": "defaultCaseCommentPattern",

    "functional/functional-parameters":         "ignoreIdentifierPattern",
    "functional/immutable-data":                "ignoreIdentifierPattern",
    "functional/no-let":                        "ignoreIdentifierPattern",
    "functional/prefer-immutable-types":        "ignoreIdentifierPattern",
    "functional/prefer-readonly-type":          "ignoreIdentifierPattern",
    "functional/type-declaration-immutability": "ignoreIdentifierPattern",
    "testing-library/consistent-data-testid":   "testIdPattern",
  } {
    for value, want := range map[string]string{
      `"break(?!s)"`: "must be a valid Go regular expression",
      `"("`:          "must be a valid Go regular expression",
      `1`:            "must be a string",
    } {
      engine := build(rule, option, value)
      err := engine.ConfigError()
      if err == nil || !strings.Contains(err.Error(), `option "`+option+`" `+want) {
        t.Errorf("%s with %s: got error %v", rule, value, err)
      }
      if _, enabled := engine.EnabledRules()[rule]; enabled {
        t.Errorf("%s with %s was enabled", rule, value)
      }
    }
    engine := build(rule, option, `"^skip\\s+this$"`)
    if err := engine.ConfigError(); err != nil || engine.EnabledRules()[rule] != SeverityError {
      t.Errorf("%s refused a valid pattern: %v", rule, err)
    }
  }

  for options, valid := range map[string]bool{
    ``:                      true,
    `{}`:                    true,
    `{"a":null}`:            true,
    `{"a":["x","y"]}`:       true,
    `{"b":"("}`:             true,
    `{"a":["x","y(?=z)"]}`:  false,
    `{"other":1,"a":"\\1"}`: false,
  } {
    if err := validatePatternOptions(json.RawMessage(options), "a"); (err == nil) != valid {
      t.Errorf("validatePatternOptions(%s) = %v", options, err)
    }
  }
}
