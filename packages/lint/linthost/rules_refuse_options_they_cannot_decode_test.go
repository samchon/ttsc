package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestRulesRefuseOptionsTheyCannotDecode verifies that fifteen rules refuse an
// option of the wrong type or outside its documented choices.
//
// Eight dropped the decoding error. `switch-exhaustiveness-check` then reported
// nothing at all, and the others went on with their defaults. Seven rules of
// Unicorn read a null as false, as an empty text or as no options.
//
//  1. Build an engine for each rule with payloads that its public option type
//     forbids.
//  2. Require a configuration error that names the option, and no dispatch.
//  3. Require the payloads that the option type permits to enable the rule. An
//     option of the first eight rules that is null counts as absent.
//  4. Run `no-misused-promises` with a null, which must keep its default checks.
//
// @evidence contracts/testing.md#behavioral-verification An unusable payload yields a ConfigError that names the option and keeps the rule out of the enabled table, and a usable one enables the rule.
// @evidence contracts/testing.md#independent-expectations Every refused and accepted payload follows from the published TypeScript option types.
// @evidence contracts/testing.md#distinguishing-cases Each rule has refused payloads beside accepted ones, and both forms of `checksVoidReturn`, `testIdAttribute` and the mode of `no-return-assign` pass.
// @evidence contracts/testing.md#execution-ownership Inline options reach the engine in the Go test process, and one short source is checked in memory. No process starts.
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
      `{"testIdPattern":"^a","testIdAttribute":1}`:          `"testIdAttribute"`,
      `{"testIdPattern":"^a","testIdAttribute":[1]}`:        `"testIdAttribute"`,
      `{"testIdPattern":"^a","testIdAttribute":["b",null]}`: `"testIdAttribute"`,
      `{"testIdPattern":"^a","customMessage":1}`:            `"customMessage"`,
    }},
    {"typescript/no-misused-promises", []string{`{"checksConditionals":false,"checksVoidReturn":false}`, `{"checksVoidReturn":{"arguments":false}}`, `{"checksVoidReturn":null}`}, map[string]string{
      `{"checksConditionals":"no"}`:             `"checksConditionals"`,
      `{"checksVoidReturn":"no"}`:               `"checksVoidReturn"`,
      `{"checksVoidReturn":{"arguments":"no"}}`: `"checksVoidReturn"`,
    }},
    {"typescript/switch-exhaustiveness-check", []string{`{"requireDefaultForNonUnion":true}`}, map[string]string{`{"requireDefaultForNonUnion":"yes"}`: `"requireDefaultForNonUnion"`}},
    {"unicorn/better-regex", []string{`{"sortCharacterClasses":false}`}, map[string]string{`null`: "an object", `{"sortCharacterClasses":null}`: `"sortCharacterClasses"`}},
    {"unicorn/filename-case", []string{`{"case":"camelCase","ignore":["a"]}`, `{"cases":{"camelCase":true},"multipleFileExtensions":false,"checkDirectories":false}`}, map[string]string{
      `null`:                            "an object",
      `{"case":null}`:                   `"case"`,
      `{"cases":null}`:                  `"cases"`,
      `{"cases":{"camelCase":null}}`:    `"cases"`,
      `{"ignore":null}`:                 `"ignore"`,
      `{"ignore":[null]}`:               `"ignore"`,
      `{"multipleFileExtensions":null}`: `"multipleFileExtensions"`,
      `{"checkDirectories":null}`:       `"checkDirectories"`,
    }},
    {"unicorn/isolated-functions", []string{`{"functions":["a"],"selectors":["Identifier"],"comments":["b"],"overrideGlobals":{"c":true,"d":"off"}}`}, map[string]string{
      `null`:                           "an object",
      `{"functions":null}`:             `"functions"`,
      `{"functions":[null]}`:           `"functions"`,
      `{"selectors":[null]}`:           `"selectors"`,
      `{"comments":[null]}`:            `"comments"`,
      `{"overrideGlobals":null}`:       `"overrideGlobals"`,
      `{"overrideGlobals":{"c":null}}`: `"c"`,
    }},
    {"unicorn/no-unnecessary-polyfills", []string{`{"targets":"node 8"}`}, map[string]string{`null`: "an object"}},
    {"unicorn/prevent-abbreviations", []string{`{"checkProperties":true,"checkShorthandImports":"internal","replacements":{"a":false,"b":{"c":true}},"allowList":{"d":true},"ignore":["e"]}`}, map[string]string{
      `null`:                              "an object",
      `{"checkProperties":null}`:          `"checkProperties"`,
      `{"checkShorthandImports":null}`:    `"checkShorthandImports"`,
      `{"replacements":{"a":null}}`:       `"a"`,
      `{"replacements":{"a":{"b":null}}}`: `"a"`,
      `{"allowList":{"a":null}}`:          `"allowList"`,
      `{"ignore":[null]}`:                 `"ignore"`,
    }},
    {"unicorn/string-content", []string{`{"patterns":{"a":"b","c":{"suggest":"","fix":false,"caseSensitive":false,"message":"d"}},"selectors":["Literal"]}`}, map[string]string{
      `null`:                                "an object",
      `{"patterns":{"a":{"suggest":null}}}`: `"suggest"`,
      `{"patterns":{"a":{"suggest":"b","fix":null}}}`:           `"fix"`,
      `{"patterns":{"a":{"suggest":"b","caseSensitive":null}}}`: `"caseSensitive"`,
      `{"patterns":{"a":{"suggest":"b","message":null}}}`:       `"message"`,
      `{"selectors":[null]}`:                                    `"selectors"`,
    }},
    {"unicorn/template-indent", []string{`{"indent":2,"tags":["a"],"functions":[],"selectors":["TemplateLiteral"],"comments":["b"]}`, `{"indent":"\t"}`}, map[string]string{
      `null`:                 "an object",
      `{"indent":null}`:      `"indent"`,
      `{"tags":[null]}`:      `"tags"`,
      `{"functions":[null]}`: `"functions"`,
      `{"selectors":[null]}`: `"selectors"`,
      `{"comments":[null]}`:  `"comments"`,
    }},
    {"unicorn/text-encoding-identifier-case", []string{`{"withDash":true}`}, map[string]string{`{"withDash":"yes"}`: `"withDash"`}},
  } {
    build := func(options string) (*Engine, bool) {
      engine := NewEngineWithResolver(InlineRuleResolver{
        Rules:   RuleConfig{c.rule: SeverityError},
        Options: RuleOptionsMap{c.rule: json.RawMessage(options)},
      })
      return engine, engine.enabled[c.rule] == SeverityError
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

  const source = "declare const load: () => Promise<void>; function f(): () => void { return load; }"
  for options, want := range map[string]int{`{"checksVoidReturn":null}`: 1, `{"checksVoidReturn":false}`: 0} {
    if _, _, findings := runRuleFindingsSnapshot(t, "typescript/no-misused-promises", source, json.RawMessage(options)); len(findings) != want {
      t.Errorf("typescript/no-misused-promises with %s reports %d times, want %d", options, len(findings), want)
    }
  }
}
