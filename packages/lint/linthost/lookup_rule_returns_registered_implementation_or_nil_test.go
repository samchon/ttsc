package linthost

import (
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

var lookupSentinel = declareFileRule(projectResultFileRuleTestDouble{name: "test/lookup-sentinel"})

// TestLookupRuleReturnsRegisteredImplementationOrNil verifies LookupRule returns
// the exact implementation registered under a name and nil for a name that was
// never registered.
//
// The hit uses a sentinel this file contributes itself, so the expectation is
// the pointer the file supplied rather than a production rule name.
//
//  1. Contribute a pointer-typed sentinel rule before the registry closes.
//  2. Look its name up and require an adapter over the identical pointer.
//  3. Look up a second, never-registered name and require nil.
//
// @evidence contracts/testing.md#behavioral-verification LookupRule returns the adapter over the identical pointer that the contribution registered for the sentinel name, and returns a nil Rule for an adjacent never-registered name instead of a placeholder.
// @evidence contracts/testing.md#independent-expectations The expected hit is the pointer the test constructed and registered; the expected miss is nil by the registry contract. Neither is derived from the production rule set or from LookupRule output.
// @evidence contracts/testing.md#distinguishing-cases One registered name and one unregistered neighbor distinguish a registry that returns anything for every name from one that returns nothing; duplicate registration and complete enumeration are owned by the duplicate-name and enumeration tests.
// @evidence contracts/testing.md#execution-ownership Unit entry TestLookupRuleReturnsRegisteredImplementationOrNil calls LookupRule in the shared linthost test process over the rules registered before the first test; it checks no repository arrangement and starts no host.
func TestLookupRuleReturnsRegisteredImplementationOrNil(t *testing.T) {
  const miss = "test/lookup-never-registered"
  got, ok := LookupRule(lookupSentinel.name).(contributorAdapter)
  if !ok || got.inner != publicrule.Rule(lookupSentinel) {
    t.Fatalf("LookupRule(%q) = %#v, want the registered pointer", lookupSentinel.name, got)
  }
  if got := LookupRule(miss); got != nil {
    t.Fatalf("LookupRule(%q) = %v, want nil", miss, got)
  }
}
