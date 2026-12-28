package linthost

import "testing"

// TestFunctionalNoReturnVoidIgnoreInferredTypesStopsAtTheNearestFunction verifies ignoreInferredTypes reads the function that holds the bare return and no function around it.
//
// The annotation of an outer function says nothing about an inner one. An inner
// function without an annotation has an inferred type, which the option skips. A
// constructor can neither declare a type nor return a value, so the rule never
// reports its bare return.
//
// 1. Parse an annotated function around an unannotated one and around a constructor, each with a bare `return;`.
// 2. Enable only functional/no-return-void with `ignoreInferredTypes: true`.
// 3. Assert neither bare return reports.
//
// @evidence contracts/testing.md#behavioral-verification runFunctionalRuleWithOptions executes the actual engine and verifies that both inner bare returns stay accepted; an exact zero-finding comparison rejects both unwanted reports and recovered engine failures.
// @evidence contracts/testing.md#independent-expectations A return statement belongs to the innermost function around it, so the authored outer annotation cannot apply. The literal source and configured option express the supported policy independently of rule output.
// @evidence contracts/testing.md#distinguishing-cases An inner function that could declare a type stands beside a constructor that cannot. The annotated getter case checks that the innermost annotation counts.
// @evidence contracts/testing.md#execution-ownership TestFunctionalNoReturnVoidIgnoreInferredTypesStopsAtTheNearestFunction is a named Go unit entry running actual TypeScript AST policy operations in the shared engine process; no consumer install, native build or real product host is used.
func TestFunctionalNoReturnVoidIgnoreInferredTypesStopsAtTheNearestFunction(t *testing.T) {
  const ruleName = "functional/no-return-void"
  for _, source := range []string{
    "function outer(): number {\n  function inner() {\n    return;\n  }\n  inner();\n  return 1;\n}",
    "function outer(): number {\n  class Inner {\n    constructor() {\n      return;\n    }\n  }\n  return 1;\n}",
  } {
    findings := runFunctionalRuleWithOptions(t, ruleName, source, `{"ignoreInferredTypes":true}`)
    assertNoFunctionalFinding(t, ruleName, findings)
  }
}
