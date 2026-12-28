package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestRulesRefuseOptionsTheyCannotUse verifies that a rule refuses an option of
// the wrong type or outside its documented choices.
//
// Such a rule went on with its defaults and said nothing, so a mistyped option
// looked like one that had no effect.
//
//  1. Build an engine for each rule with payloads that its public option type
//     forbids.
//  2. Require a configuration error that names the option, and no dispatch.
//  3. Require a payload that the option type permits to enable the rule.
//
// @evidence contracts/testing.md#behavioral-verification An unusable payload yields a ConfigError that names the option and keeps the rule out of the enabled table, and a usable one enables the rule.
// @evidence contracts/testing.md#independent-expectations Every refused and accepted payload follows from the published TypeScript option types, and the broken patterns are open groups or classes that no regular expression syntax permits.
// @evidence contracts/testing.md#distinguishing-cases Each rule has refused payloads beside an accepted one, and rules with choices have both a value of the wrong type and an unknown choice.
// @evidence contracts/testing.md#execution-ownership NewEngineWithResolver runs in the Go test process with inline options. No source is parsed and no process starts.
func TestRulesRefuseOptionsTheyCannotUse(t *testing.T) {
  build := func(rule, options string) *Engine {
    return NewEngineWithResolver(InlineRuleResolver{
      Rules:   RuleConfig{rule: SeverityError},
      Options: RuleOptionsMap{rule: json.RawMessage(options)},
    })
  }
  const boundariesValid = `{"elements":[{"type":"app","pattern":"src/**","entry":"index.ts"}],"default":"disallow"}`
  // Each refused payload is listed with what the error has to name.
  boundariesRefused := map[string]string{
    `{"default":""}`:          `"default"`,
    `{"default":"deny"}`:      `"default"`,
    `{"elements":"app"}`:      `"elements"`,
    `{"disallow":[1]}`:        "array of strings",
    `{"disallow":["a",null]}`: "array of strings",
    `{"rules":[{"from":1}]}`:  "array of strings",
  }
  for _, c := range []struct {
    rule    string
    valid   string
    refused map[string]string
  }{
    {"boundaries/element-types", boundariesValid, boundariesRefused},
    {"boundaries/external", boundariesValid, boundariesRefused},
    {"boundaries/entry-point", boundariesValid, boundariesRefused},
    {"boundaries/no-private", boundariesValid, boundariesRefused},
    {"boundaries/no-unknown", boundariesValid, boundariesRefused},

    {"cypress/unsafe-to-chain-command", `{"methods":["click"]}`, map[string]string{`{"methods":"click"}`: `"methods"`}},
    {"default-case", `{"commentPattern":"^skip$"}`, map[string]string{`[]`: "an object"}},
    {"grouped-accessor-pairs", `"getBeforeSet"`, map[string]string{`"getFirst"`: `"getBeforeSet"`, `""`: `"getBeforeSet"`, `true`: "a string"}},
    {"no-duplicate-imports", `{"includeExports":true}`, map[string]string{`{"includeExports":"yes"}`: `"includeExports"`}},
    {"no-else-return", `{"allowElseIf":false}`, map[string]string{`{"allowElseIf":"no"}`: `"allowElseIf"`}},
    {"no-empty", `{"allowEmptyCatch":true}`, map[string]string{`{"allowEmptyCatch":"yes"}`: `"allowEmptyCatch"`}},
    {"no-empty-function", `{"allow":["methods","overrideMethods"]}`, map[string]string{`{"allow":["method"]}`: `"allow"`, `{"allow":[""]}`: `"allow"`, `{"allow":"methods"}`: `"allow"`}},
    {"no-extend-native", `{"exceptions":["Array"]}`, map[string]string{`{"exceptions":"Array"}`: `"exceptions"`, `{"exceptions":[null]}`: "cannot hold null"}},
    {"no-fallthrough", `{"allowEmptyCase":true}`, map[string]string{`{"allowEmptyCase":1}`: `"allowEmptyCase"`}},
    {"no-inner-declarations", `["both",{"blockScopedFunctions":"disallow"}]`, map[string]string{
      `""`: `"both"`,
      `["functions",{"blockScopedFunctions":""}]`: `"blockScopedFunctions"`,
      `"variables"`: `"both"`,
      `["functions",{"blockScopedFunctions":"forbid"}]`: `"blockScopedFunctions"`,
      `["functions",{"blockScopedFunctions":true}]`:     `"blockScopedFunctions"`,
    }},
    {"no-invalid-this", `{"capIsConstructor":false}`, map[string]string{`{"capIsConstructor":"no"}`: `"capIsConstructor"`}},
    {"no-mixed-operators", `{"groups":[["&&","||","??","?:"],["~","in"]]}`, map[string]string{
      `{"groups":[["&&",""]]}`:        `"groups"`,
      `{"groups":[["&&","and"]]}`:     `"groups"`,
      `{"groups":["&&"]}`:             `"groups`,
      `{"allowSamePrecedence":"yes"}`: `"allowSamePrecedence"`,
    }},
    {"no-promise-executor-return", `{"allowVoid":true}`, map[string]string{`{"allowVoid":"yes"}`: `"allowVoid"`}},
    {"react-perf/jsx-no-new-object-as-prop", `{"nativeAllowList":["style"]}`, map[string]string{
      `{"nativeAllowList":""}`:             `"nativeAllowList"`,
      `{"nativeAllowList":"style"}`:        `"nativeAllowList"`,
      `{"nativeAllowList":[1]}`:            `"nativeAllowList"`,
      `{"nativeAllowList":["style",null]}`: `"nativeAllowList"`,
    }},
    {"react/only-export-components", `{"allowExportNames":["meta"]}`, map[string]string{`{"allowExportNames":"meta"}`: `"allowExportNames"`}},

    {"typescript/ban-ts-comment", `{"ts-check":true,"ts-ignore":"allow-with-description","ts-expect-error":{"descriptionFormat":"^: TS"}}`, map[string]string{
      `{"ts-ignore":""}`:                              `"ts-ignore"`,
      `{"ts-ignore":5}`:                               `"ts-ignore"`,
      `{"ts-expect-error":"allow"}`:                   `"ts-expect-error"`,
      `{"ts-expect-error":{"descriptionFormat":"("}}`: `"ts-expect-error"`,
      `{"minimumDescriptionLength":"3"}`:              `"minimumDescriptionLength"`,
    }},
    {"typescript/no-floating-promises", `{"allowForKnownSafeCalls":[{"from":"package","name":["test"],"package":"node:test"}]}`, map[string]string{
      `{"allowForKnownSafeCalls":[{"from":"package"}]}`:              `"name"`,
      `{"allowForKnownSafePromises":[{"from":"module","name":"A"}]}`: `"from"`,
      `{"ignoreVoid":"yes"}`: `"ignoreVoid"`,
    }},

    {"functional/functional-parameters", `{"enforceParameterCount":"atLeastOne"}`, map[string]string{
      `{"enforceParameterCount":""}`:    `"enforceParameterCount"`,
      `{"enforceParameterCount":"one"}`: `"enforceParameterCount"`,
      `{"allowRestParameter":1}`:        `"allowRestParameter"`,
    }},
    {"functional/immutable-data", `{"ignoreCodePattern":"count++"}`, map[string]string{`{"ignoreCodePattern":1}`: `"ignoreCodePattern"`, `{"ignoreMapsAndSets":1}`: `"ignoreMapsAndSets"`}},
    {"functional/no-let", `{"allowInFunctions":true}`, map[string]string{`{"allowInFunctions":"yes"}`: `"allowInFunctions"`}},
    {"functional/no-mixed-types", `{"checkInterfaces":false}`, map[string]string{`{"checkInterfaces":"no"}`: `"checkInterfaces"`}},
    {"functional/no-return-void", `{"allowNull":false}`, map[string]string{`{"allowNull":"no"}`: `"allowNull"`}},
    {"functional/no-try-statements", `{"allowCatch":true}`, map[string]string{`{"allowCatch":"yes"}`: `"allowCatch"`}},
    {"functional/prefer-immutable-types", `{"ignoreCodePattern":["A"]}`, map[string]string{`{"ignoreCodePattern":[1]}`: `"ignoreCodePattern"`, `{"ignoreCodePattern":["A",null]}`: `"ignoreCodePattern"`}},
    {"functional/prefer-readonly-type", `{"ignoreClass":"fieldsOnly"}`, map[string]string{`{"ignoreClass":""}`: `"ignoreClass"`, `{"ignoreClass":"fields"}`: `"ignoreClass"`, `{"ignoreInterface":1}`: `"ignoreInterface"`}},
    {"functional/prefer-tacit", `{"checkMemberExpressions":false}`, map[string]string{`{"checkMemberExpressions":"no"}`: `"checkMemberExpressions"`}},
    {"functional/readonly-type", `{"prefer":"generic"}`, map[string]string{`{"prefer":""}`: `"prefer"`, `{"prefer":"array"}`: `"prefer"`, `{"prefer":1}`: `"prefer"`}},
    {"functional/type-declaration-immutability", `{"ignoreInterfaces":true}`, map[string]string{`{"ignoreInterfaces":"yes"}`: `"ignoreInterfaces"`}},

    {"format/sort-exports", `{"order":["<TYPES>","^[.]"]}`, map[string]string{`{"order":["["]}`: `"["`, `{"order":"^[.]"}`: `"order"`}},
    {"format/sort-imports", `{"order":["<TYPES>^[.]","","^[.]"]}`, map[string]string{
      `{"order":["[","^[.]"]}`:                         `"["`,
      `{"order":["<TYPES>[","<THIRD_PARTY_MODULES>"]}`: `"<TYPES>["`,
      `{"caseSensitive":"yes"}`:                        `"caseSensitive"`,
    }},
  } {
    for options, want := range c.refused {
      engine := build(c.rule, options)
      err := engine.ConfigError()
      if err == nil {
        t.Errorf("%s accepted %s", c.rule, options)
      } else if !strings.Contains(err.Error(), c.rule) || !strings.Contains(err.Error(), want) {
        t.Errorf("%s with %s: the error does not name %s: %v", c.rule, options, want, err)
      }
      if _, enabled := engine.enabled[c.rule]; enabled {
        t.Errorf("%s was enabled with %s", c.rule, options)
      }
    }
    engine := build(c.rule, c.valid)
    if err := engine.ConfigError(); err != nil || engine.enabled[c.rule] != SeverityError {
      t.Errorf("%s refused %s: %v", c.rule, c.valid, err)
    }
  }
}
