package linthost

import "testing"

// TestObservedRulesAskForNoType verifies that no built-in rule both reads what
// lies outside its source and asks the checker.
//
// The findings of such a rule are kept while the files, directories and module
// resolutions it read stand. A type is none of them, so a finding that rests on
// one would outlive it.
//
//  1. Look up every registered built-in rule.
//  2. Require that those which read external state need no checker.
//
// @evidence contracts/testing.md#behavioral-verification The registry supplies the rules and the engine's own questions classify each one.
// @evidence contracts/testing.md#independent-expectations The record of a kept finding names no type, so the two properties exclude each other.
// @evidence contracts/testing.md#distinguishing-cases The registry holds rules with either property alone, and the unit requires that it saw one of each.
// @evidence contracts/testing.md#execution-ownership The unit reads the registry of the lint Go process and runs no rule.
func TestObservedRulesAskForNoType(t *testing.T) {
  observed, typed := 0, 0
  for _, name := range AllRuleNames() {
    rule := LookupRule(name)
    if !isBuiltInFileRule(name, rule) {
      continue
    }
    if ruleNeedsTypeChecker(rule) {
      typed++
    }
    if ruleReadsExternalState(rule) {
      observed++
      if ruleNeedsTypeChecker(rule) {
        t.Errorf("%s reads external state and needs the checker", name)
      }
    }
  }
  if observed == 0 || typed == 0 {
    t.Fatalf("found %d rules that read external state and %d that need the checker", observed, typed)
  }
}
