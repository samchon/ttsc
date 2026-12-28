package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestRulesRefuseOptionsTheyCannotDecode verifies that eight rules refuse an
// option of the wrong type or outside its documented choices.
//
// They dropped the decoding error. `switch-exhaustiveness-check` then reported
// nothing at all, and the others went on with their defaults.
//
//  1. Build an engine for each rule with payloads that its public option type
//     forbids.
//  2. Require a configuration error that names the option, and no dispatch.
//  3. Require the payloads that the option type permits to enable the rule. An
//     option that is null counts as absent.
//
// @evidence contracts/testing.md#behavioral-verification An unusable payload yields a ConfigError that names the option and keeps the rule out of the enabled table, and a usable one enables the rule.
// @evidence contracts/testing.md#independent-expectations Every refused and accepted payload follows from the published TypeScript option types.
// @evidence contracts/testing.md#distinguishing-cases Each rule has refused payloads beside accepted ones, and both forms of `checksVoidReturn`, `testIdAttribute` and the mode of `no-return-assign` pass.
// @evidence contracts/testing.md#execution-ownership NewEngineWithResolver runs in the Go test process with inline options. No source is parsed and no process starts.
func TestRulesRefuseOptionsTheyCannotDecode(t *testing.T) {
  for _, c := range []struct {
    rule    string
    valid   []string
    refused map[string]string
  }{
    {"no-return-assign", []string{`"always"`, `["except-parens"]`, `[]`}, map[string]string{`"sometimes"`: `"except-parens"`, `true`: "a string", `["sometimes"]`: `"always"`}},
    {"no-unused-expressions", []string{`{"allowTernary":true}`, `{"allowTernary":null}`}, map[string]string{`{"allowTernary":"yes"}`: `"allowTernary"`}},
    {"prefer-const", []string{`{"destructuring":"all"}`, `{"destructuring":"any","ignoreReadBeforeAssign":true}`, `{"destructuring":null}`}, map[string]string{
      `{"destructuring":"foo"}`:        `"destructuring"`,
      `{"destructuring":true}`:         `"destructuring"`,
      `{"ignoreReadBeforeAssign":"a"}`: `"ignoreReadBeforeAssign"`,
    }},
    {"storybook/no-uninstalled-addons", []string{`{"packageJsonLocation":"a.json","ignore":["b"]}`}, map[string]string{`{"packageJsonLocation":1}`: `"packageJsonLocation"`, `{"ignore":"b"}`: `"ignore"`}},
    {"testing-library/consistent-data-testid", []string{`{"testIdPattern":"^a"}`, `{"testIdPattern":"^a","testIdAttribute":"b"}`, `{"testIdPattern":"^a","testIdAttribute":["b","c"],"customMessage":"d"}`}, map[string]string{
      `{"testIdPattern":"^a","testIdAttribute":1}`:   `"testIdAttribute"`,
      `{"testIdPattern":"^a","testIdAttribute":[1]}`: `"testIdAttribute"`,
      `{"testIdPattern":"^a","customMessage":1}`:     `"customMessage"`,
    }},
    {"typescript/no-misused-promises", []string{`{"checksConditionals":false,"checksVoidReturn":false}`, `{"checksVoidReturn":{"arguments":false}}`}, map[string]string{
      `{"checksConditionals":"no"}`:             `"checksConditionals"`,
      `{"checksVoidReturn":"no"}`:               `"checksVoidReturn"`,
      `{"checksVoidReturn":{"arguments":"no"}}`: `"checksVoidReturn"`,
    }},
    {"typescript/switch-exhaustiveness-check", []string{`{"requireDefaultForNonUnion":true}`}, map[string]string{`{"requireDefaultForNonUnion":"yes"}`: `"requireDefaultForNonUnion"`}},
    {"unicorn/text-encoding-identifier-case", []string{`{"withDash":true}`}, map[string]string{`{"withDash":"yes"}`: `"withDash"`}},
  } {
    build := func(options string) (*Engine, bool) {
      engine := NewEngineWithResolver(InlineRuleResolver{
        Rules:   RuleConfig{c.rule: SeverityError},
        Options: RuleOptionsMap{c.rule: json.RawMessage(options)},
      })
      return engine, engine.EnabledRules()[c.rule] == SeverityError
    }
    for options, want := range c.refused {
      engine, enabled := build(options)
      err := engine.ConfigError()
      if err == nil {
        t.Errorf("%s accepted %s", c.rule, options)
      } else if !strings.Contains(err.Error(), c.rule) || !strings.Contains(err.Error(), want) {
        t.Errorf("%s with %s: the error does not name %s: %v", c.rule, options, want, err)
      }
      if enabled {
        t.Errorf("%s was enabled with %s", c.rule, options)
      }
    }
    for _, options := range c.valid {
      if engine, enabled := build(options); engine.ConfigError() != nil || !enabled {
        t.Errorf("%s refused %s: %v", c.rule, options, engine.ConfigError())
      }
    }
  }
}
