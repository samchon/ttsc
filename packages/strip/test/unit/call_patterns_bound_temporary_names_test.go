package strip_test

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestCallPatternsBoundTemporaryNames verifies that a long tail costs no
// temporary heap buffer when only a short prefix matters (#3272).
//
//  1. Count allocations on deep matches and misses with the default rules.
//  2. Check each name around a wildcard prefix and an exact rule.
//  3. Repeat with a prefix longer than the local buffer.
//
// @evidence contracts/testing.md#behavioral-verification The driver parses each policy and judges statement nodes built before the allocation count.
// @evidence contracts/testing.md#independent-expectations The default rules inspect at most two names and whether more follow. Only assert accepts deeper calls. A wildcard requires at least one more name.
// @evidence contracts/testing.md#distinguishing-cases Equal, shorter and longer calls, altered roots, different properties and several wrap positions distinguish the prefix from the tail.
// @evidence contracts/testing.md#execution-ownership The unit owns its syntax factory and uses Go allocation counts in process.
func TestCallPatternsBoundTemporaryNames(t *testing.T) {
  defaults, err := stripParseStrip(nil)
  if err != nil {
    t.Fatal(err)
  }
  tail := strings.Repeat(".child", 128)
  for name, want := range map[string]bool{
    "assert" + tail:      true,
    "console.log" + tail: false,
    "other" + tail:       false,
  } {
    stmt := stripCallStatement(name)
    if stripShouldStripStatement(stmt, defaults) != want {
      t.Fatalf("default policy on %s: want %t", name, want)
    }
    if n := testing.AllocsPerRun(20, func() { stripShouldStripStatement(stmt, defaults) }); n != 0 {
      t.Errorf("allocated for discarded callee segments: %.0f", n)
    }
  }

  for _, prefix := range []string{"a.b", "a.b.c.d.e.f.g", "a.b.c.d.e.f.g.h", "a.b.c.d.e.f.g.h.i.j"} {
    policy, err := stripParseStrip(map[string]any{"calls": []any{prefix + ".*", "log.write"}})
    if err != nil {
      t.Fatal(err)
    }
    if stripMatchesCall(policy, prefix) || stripMatchesCall(policy, "a") || !stripMatchesCall(policy, "log.write") {
      t.Fatalf("wrong exact or bare prefix decision for %s", prefix)
    }
    for count := 1; count <= 24; count++ {
      suffix := strings.Repeat(".z", count)
      if !stripMatchesCall(policy, prefix+suffix) ||
        stripMatchesCall(policy, "x"+prefix[1:]+suffix) ||
        stripMatchesCall(policy, prefix[:len(prefix)-1]+"x"+suffix) ||
        stripMatchesCall(policy, "log.write"+suffix) {
        t.Fatalf("wrong prefix decision for %s with %d more names", prefix, count)
      }
    }
  }
}

// stripCallStatement builds the statement `name()` for a dotted name.
func stripCallStatement(name string) *shimast.Node {
  factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  parts := strings.Split(name, ".")
  callee := factory.NewIdentifier(parts[0])
  for _, part := range parts[1:] {
    callee = factory.NewPropertyAccessExpression(callee, nil, factory.NewIdentifier(part), shimast.NodeFlagsNone)
  }
  call := factory.NewCallExpression(callee, nil, nil, factory.NewNodeList(nil), shimast.NodeFlagsNone)
  return factory.NewExpressionStatement(call)
}
