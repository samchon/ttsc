package main

import "testing"

// TestIgnoreRuleStandsOnlyOnAStateThatWasRead verifies a rule file whose
// metadata could not be read twice does not count as unmoved.
//
// Two failures compare equal and prove nothing about the file, while a file
// that is absent both times proves that it brings no rule.
//
//  1. Compare an unreadable state with itself, and require that it does not stand.
//  2. Compare an absent state with itself, and require that it stands.
//
// @evidence contracts/testing.md#behavioral-verification The production comparison judges two recorded rules.
// @evidence contracts/testing.md#independent-expectations Only an observed state can prove that nothing moved, and absence is one.
// @evidence contracts/testing.md#distinguishing-cases Both pairs are equal, so a comparison by equality alone fails the first.
// @evidence contracts/testing.md#execution-ownership In-process Go unit without a file or a process.
func TestIgnoreRuleStandsOnlyOnAStateThatWasRead(t *testing.T) {
  unknown, missing := diskMetadata{}, diskMetadata{status: diskMissing}
  membership := ignoredMembership{rules: map[string]ignoreRule{"unknown": {metadata: unknown}, "missing": {metadata: missing}}}
  if membership.stands("unknown", unknown, &diskWitness{}) {
    t.Error("an unreadable rule file stands")
  }
  if !membership.stands("missing", missing, &diskWitness{}) {
    t.Error("an absent rule file does not stand")
  }
}
