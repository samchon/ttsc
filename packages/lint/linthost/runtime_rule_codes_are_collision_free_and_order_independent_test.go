package linthost

import (
  "fmt"
  "hash/fnv"
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

type runtimeRuleCodeTestRule struct{ name string }

func (rule runtimeRuleCodeTestRule) Name() string             { return rule.name }
func (runtimeRuleCodeTestRule) Visits() []shimast.Kind        { return nil }
func (runtimeRuleCodeTestRule) Check(*Context, *shimast.Node) {}

// TestRuntimeRuleCodesAreCollisionFreeAndOrderIndependent verifies contributed
// rules reach the same complete-set allocator as built-in diagnostics.
//
// Contributor names are not frozen in the package ledger because the host does
// not control their installed set. For one unchanged set, however, registration
// order must not affect codes and a legacy hash collision must never leak into
// the native diagnostic stream, including across file and project rules.
//
//  1. Insert a synthetic colliding file/project contributor pair in forward order.
//  2. Reinsert the same pair in reverse order and compare assignments.
//  3. Require both mappings to remain distinct from each other and built-ins.
//
// @evidence contracts/testing.md#behavioral-verification The registry's code, which RuleCode asks for the registry of the process, resolves a synthetic colliding file/project rule pair to distinct reserved-band codes that do not reuse any built-in reservation, with identical mappings after reversed insertion order.
// @evidence contracts/testing.md#independent-expectations Different public rule identities must receive different codes in literal [9000,18000), all frozen built-in codes remain reserved, and unchanged membership determines registration-order independence. The second run is an ordering control, not an oracle for absolute code assignments.
// @evidence contracts/testing.md#distinguishing-cases The original colliding pair spans a registered file rule and an installed project contributor; both insertion orders and every built-in reservation are checked. Explicit band checks reject absent/default-zero assignments, and each order fills a registry of its own.
// @evidence contracts/testing.md#execution-ownership Registries of the case, with the rules of the process in them, resolve codes in one Go process, using synthetic collision names only as inputs. This unit owns live allocator integration; contributor producer/linkage is not claimed, and no native build, install or subprocess executes.
func TestRuntimeRuleCodesAreCollisionFreeAndOrderIndependent(t *testing.T) {
  // Prepare colliding inputs with the standard FNV reference, independently of
  // the allocator package's private fixture helper and production hash wrapper.
  seen := make(map[uint32]string)
  var left, right string
  for index := 0; index < 20000; index++ {
    name := fmt.Sprintf("contributor/collision-shield-%05d", index)
    hash := fnv.New32a()
    _, _ = hash.Write([]byte(name))
    slot := hash.Sum32() % 9000
    if slot == 0 {
      continue
    }
    if previous, exists := seen[slot]; exists {
      left, right = previous, name
      break
    }
    seen[slot] = name
  }
  if left == "" || right == "" {
    t.Fatal("failed to prepare a synthetic legacy-code collision")
  }
  forward := runtimeCodesForInsertionOrder(t, left, []string{left, right})
  reverse := runtimeCodesForInsertionOrder(t, left, []string{right, left})
  if !reflect.DeepEqual(forward, reverse) {
    t.Fatalf("runtime codes depend on registration order: forward=%#v reverse=%#v", forward, reverse)
  }
  if forward[left] == forward[right] {
    t.Fatalf("runtime collision for %q and %q at %d", left, right, forward[left])
  }
  for _, name := range []string{left, right} {
    if code := forward[name]; code < 9000 || code >= 18000 {
      t.Fatalf("runtime code for %q outside reserved band: %d", name, code)
    }
  }
  for builtInName, builtInCode := range builtInRuleCodes {
    if forward[left] == builtInCode || forward[right] == builtInCode {
      t.Fatalf("runtime code overlaps built-in %q at %d", builtInName, builtInCode)
    }
  }
}

func runtimeCodesForInsertionOrder(t *testing.T, fileName string, names []string) map[string]int32 {
  t.Helper()
  registry := fixtureRegistry()
  var refused strings.Builder
  for _, name := range names {
    if name == fileName {
      registry.add(runtimeRuleCodeTestRule{name: name})
      continue
    }
    registry.installProjectContributors([]publicrule.ProjectRule{projectRuleTestDouble{name: name}}, &refused)
  }
  if refused.Len() != 0 {
    t.Fatal(refused.String())
  }
  codes := make(map[string]int32, len(names))
  for _, name := range names {
    codes[name] = registry.code(name)
  }
  return codes
}
