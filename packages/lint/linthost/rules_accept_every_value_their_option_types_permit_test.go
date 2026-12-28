package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestRulesAcceptEveryValueTheirOptionTypesPermit verifies that a rule takes
// each form of value that its published option type permits.
//
// A rule refuses options that it cannot use, so a choice missing from its list
// would stop a configuration that the type checker accepts.
//
//  1. List the options of each rule with every choice, every kind of a union and
//     the edges of open types.
//  2. Build an engine for each value, and one for the option set to null.
//  3. Require no configuration error and the rule enabled.
//
// @evidence contracts/testing.md#behavioral-verification NewEngineWithResolver validates each payload, and the case reads its ConfigError and its table of enabled rules.
// @evidence contracts/testing.md#independent-expectations The values are copied from the published TypeScript option types, not from the lists in the rules. Null is what JSON writes for an option without a value.
// @evidence contracts/testing.md#distinguishing-cases Each choice stands alone, so one that is missing fails by name. The refused values belong to the test of options that rules cannot use.
// @evidence contracts/testing.md#execution-ownership NewEngineWithResolver runs in the Go test process with inline options. No source is parsed and no process starts.
func TestRulesAcceptEveryValueTheirOptionTypesPermit(t *testing.T) {
  const flag = `true false`
  const names = `[] ["a","b"]`
  const nameOrNames = `"a" [] ["a","b"]`
  const directive = `true false "allow-with-description" {"descriptionFormat":"^:.+$"}`
  const specifiers = `[] ["a"] [{"from":"file","name":"a"}] [{"from":"file","name":["a","b"],"path":"src/a.ts"}] [{"from":"lib","name":"a"}] [{"from":"package","name":"a","package":"p"}]`
  const elements = `[] [{"type":"a","pattern":"a/**"}] [{"type":"a","pattern":"a/**","entry":"i.ts","private":["p","q"]}]`
  // The values of an option are divided by spaces.
  for rule, options := range map[string]map[string]string{
    "boundaries/element-types": {
      "elements": elements,
      "default":  `"allow" "disallow"`,
      "rules":    `[] [{"from":"a","allow":["b"],"disallow":"c","message":"m"}] [{"from":["a","b"]}]`,
    },
    "boundaries/external":    {"allow": nameOrNames, "disallow": nameOrNames, "message": `"m"`},
    "boundaries/entry-point": {"elements": elements},
    "boundaries/no-private":  {"elements": elements},
    "boundaries/no-unknown":  {"elements": elements},

    "cypress/unsafe-to-chain-command": {"methods": names},
    "default-case":                    {"commentPattern": `"^a$"`},
    "no-duplicate-imports":            {"allowSeparateTypeImports": flag, "includeExports": flag},
    "no-else-return":                  {"allowElseIf": flag},
    "no-empty":                        {"allowEmptyCatch": flag},
    "no-empty-function": {
      "allow": `[] ["functions"] ["arrowFunctions"] ["generatorFunctions"] ["methods"] ["generatorMethods"] ["getters"] ["setters"] ["constructors"] ["asyncFunctions"] ["asyncMethods"] ["privateConstructors"] ["protectedConstructors"] ["decoratedFunctions"] ["overrideMethods"]`,
    },
    "no-extend-native": {"exceptions": names},
    "no-fallthrough":   {"commentPattern": `"^a$"`, "allowEmptyCase": flag, "reportUnusedFallthroughComment": flag},
    "no-invalid-this":  {"capIsConstructor": flag},
    "no-mixed-operators": {
      "groups":              `[] [[]] [["+","-","*","/","%","**"]] [["&","|","^","~","<<",">>",">>>"]] [["==","!=","===","!==",">",">=","<","<="],["&&","||"]] [["in","instanceof","??","?:"]]`,
      "allowSamePrecedence": flag,
    },
    "no-promise-executor-return":      {"allowVoid": flag},
    "react-perf/jsx-no-jsx-as-prop":   {"nativeAllowList": `"all" ` + names},
    "react/only-export-components":    {"extraHOCs": names, "allowExportNames": names, "allowConstantExport": flag, "checkJS": flag},
    "typescript/ban-ts-comment":       {"minimumDescriptionLength": `0 3 2.5`, "ts-check": directive, "ts-expect-error": directive, "ts-ignore": directive, "ts-nocheck": directive},
    "typescript/no-floating-promises": {"allowForKnownSafeCalls": specifiers, "allowForKnownSafePromises": specifiers, "checkThenables": flag, "ignoreIIFE": flag, "ignoreVoid": flag},

    "functional/functional-parameters":  {"ignoreIdentifierPattern": nameOrNames, "ignoreCodePattern": nameOrNames, "allowRestParameter": flag, "allowArgumentsKeyword": flag, "enforceParameterCount": flag + ` "atLeastOne" "exactlyOne"`},
    "functional/immutable-data":         {"ignoreIdentifierPattern": nameOrNames, "ignoreCodePattern": nameOrNames, "ignoreMapsAndSets": flag},
    "functional/no-let":                 {"ignoreIdentifierPattern": nameOrNames, "ignoreCodePattern": nameOrNames, "allowInForLoopInit": flag, "allowInFunctions": flag},
    "functional/no-mixed-types":         {"checkInterfaces": flag, "checkTypeLiterals": flag},
    "functional/no-return-void":         {"allowNull": flag, "allowUndefined": flag, "ignoreInferredTypes": flag},
    "functional/no-try-statements":      {"allowCatch": flag, "allowFinally": flag},
    "functional/prefer-immutable-types": {"ignoreIdentifierPattern": nameOrNames, "ignoreCodePattern": nameOrNames},
    "functional/prefer-readonly-type":   {"allowLocalMutation": flag, "allowMutableReturnType": flag, "checkImplicit": flag, "ignoreCollections": flag, "ignoreClass": flag + ` "fieldsOnly"`, "ignoreInterface": flag},
    "functional/prefer-tacit":           {"checkMemberExpressions": flag},
    "functional/readonly-type":          {"prefer": `"keyword" "generic"`},
    "functional/type-declaration-immutability": {
      "rules":            `[] [{"identifiers":"^A$","immutability":"ReadonlyDeep"}] [{"identifiers":["A","B"]}]`,
      "ignoreInterfaces": flag,
    },
  } {
    payloads := []string{`{}`}
    for option, values := range options {
      for _, value := range append(strings.Fields(values), "null") {
        payloads = append(payloads, `{"`+option+`":`+value+`}`)
      }
    }
    assertOptionsAccepted(t, rule, payloads...)
  }
  assertOptionsAccepted(t, "grouped-accessor-pairs", `"anyOrder"`, `"getBeforeSet"`, `"setBeforeGet"`)
  assertOptionsAccepted(t, "no-inner-declarations", `"functions"`, `"both"`,
    `["both",{}]`, `["both",{"blockScopedFunctions":null}]`,
    `["functions",{"blockScopedFunctions":"allow"}]`, `["functions",{"blockScopedFunctions":"disallow"}]`)
}

func assertOptionsAccepted(t *testing.T, rule string, payloads ...string) {
  t.Helper()
  for _, options := range payloads {
    engine := NewEngineWithResolver(InlineRuleResolver{
      Rules:   RuleConfig{rule: SeverityError},
      Options: RuleOptionsMap{rule: json.RawMessage(options)},
    })
    if err := engine.ConfigError(); err != nil || engine.EnabledRules()[rule] != SeverityError {
      t.Errorf("%s refused %s: %v", rule, options, err)
    }
  }
}
