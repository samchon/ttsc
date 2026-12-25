package linthost

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// duplicateGuardRule is a minimal rule type used solely by
// TestRegisterRejectsDuplicateRuleName to trip the duplicate-name panic
// guard behind `Register`. Its `Name()` returns a stable id that does not
// collide with any built-in rule.
type duplicateGuardRule struct{ name string }

func (r duplicateGuardRule) Name() string                  { return r.name }
func (r duplicateGuardRule) Visits() []shimast.Kind        { return nil }
func (r duplicateGuardRule) Check(*Context, *shimast.Node) {}

// TestRegisterRejectsDuplicateRuleName verifies the duplicate-name panic
// branch in `Register`. A regression that accidentally removed the
// guard would let one rule shadow another silently — the first
// registration wins or loses depending on iteration order, and no test
// would notice.
//
//  1. Pick a sentinel rule name not used by any registered rule.
//  2. Register a stub rule under that name in a registry of the test.
//  3. Register the same name again and assert that the registry panics
//     with a message containing the rule name.
//  4. Require the original implementation to survive rejection.
//
// @evidence contracts/testing.md#behavioral-verification The registry's add, which Register calls for the registry of the process, accepts a fresh sentinel implementation, rejects a second registration of its identity with a named panic, and keeps the first implementation after that rejection.
// @evidence contracts/testing.md#independent-expectations The registry identity contract forbids silently replacing a registered rule; independent first-pointer identity, the authored sentinel name and a required panic establish acceptance, rejection and preservation.
// @evidence contracts/testing.md#distinguishing-cases Owns unique-name acceptance followed by duplicate-name rejection and original-instance preservation; nil registration is outside this duplicate-identity scenario.
// @evidence contracts/testing.md#execution-ownership TestRegisterRejectsDuplicateRuleName fills a registry of its own in the shared Go unit process with a private rule stub; no consumer, compilation or real product host is involved.
func TestRegisterRejectsDuplicateRuleName(t *testing.T) {
  name := "test/duplicate-guard-sentinel"
  first := &duplicateGuardRule{name: name}
  registry := fixtureRegistry(first)
  if registry.rules[name] != Rule(first) {
    t.Fatal("first registration did not retain its implementation")
  }

  defer func() {
    r := recover()
    if r == nil {
      t.Fatal("the second registration did not panic on duplicate name")
    }
    if registry.rules[name] != Rule(first) {
      t.Error("rejected duplicate replaced the first implementation")
    }
    msg, ok := r.(string)
    if !ok {
      t.Fatalf("panic value is %T, want string: %v", r, r)
    }
    if !strings.Contains(msg, name) {
      t.Errorf("panic message %q does not mention the duplicate rule name %q", msg, name)
    }
  }()
  registry.add(duplicateGuardRule{name: name})
}
