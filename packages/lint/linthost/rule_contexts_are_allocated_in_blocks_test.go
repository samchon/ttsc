package linthost

import (
  "fmt"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestRuleContextsAreAllocatedInBlocks verifies a walk allocates its Contexts
// together, while every rule still gets one of its own.
//
// Each Context was once an object of its own, over a million of them in one
// full check. They filled the spans of the objects that a resident host keeps,
// so the heap held about 100 MiB of nearly empty spans after the check.
//
//  1. Bind a file to 40 rules and ask for the Context of each, twice.
//  2. Require one Context per rule, which names its rule and is no other's.
//  3. Require fewer than one allocation for four Contexts.
//
// @evidence contracts/testing.md#behavioral-verification The engine binds a parsed file and ruleBinding.context hands out the Contexts that filePass.check asks for.
// @evidence contracts/testing.md#independent-expectations The number of rules is authored, and the bound on allocations is a fixed share of that number, not the size of the product's blocks.
// @evidence contracts/testing.md#distinguishing-cases Many rules separate shared allocation from one object each, repeated requests separate a kept Context from a new one, and the rule each Context names separates its own place from another's.
// @evidence contracts/testing.md#execution-ownership One virtual file needs no Program, checker or process.
func TestRuleContextsAreAllocatedInBlocks(t *testing.T) {
  const count = 40
  rules := make([]*passRule, count)
  resolved := RuleConfig{}
  for i := range rules {
    rules[i] = &passRule{
      name:  fmt.Sprintf("test/context-block-%02d", i),
      kinds: []shimast.Kind{shimast.KindDebuggerStatement},
      check: func(*Context, *shimast.Node) {},
    }
    resolved[rules[i].name] = SeverityError
  }
  engine := newPassRuleEngine(t, rules...)
  f := &fileLint{
    lint:   &packageLint{engine: engine},
    file:   passFiles(t, "context-block", 1, "debugger;\n")[0],
    scopes: everyScope,
  }
  f.entry.resolved = ResolvedRuleConfig{Rules: resolved}

  binding := engine.bindFileRules(f, &f.syntax, bothPasses)
  bound := binding.byKind[shimast.KindDebuggerStatement]
  if len(bound) != count {
    t.Fatalf("%d rules are bound, want %d", len(bound), count)
  }
  seen := map[*Context]bool{}
  for i := range bound {
    ctx := binding.context(&bound[i])
    if seen[ctx] {
      t.Fatalf("rule %d shares the Context of another rule", i)
    }
    seen[ctx] = true
  }
  for i := range bound {
    ctx := binding.context(&bound[i])
    if !seen[ctx] {
      t.Fatalf("rule %d got a second Context", i)
    }
    if ctx.rule != bound[i].rule || ctx.File != f.file || ctx.Severity != SeverityError {
      t.Fatalf("the Context of rule %d describes another rule or file", i)
    }
  }

  bind := func() *ruleBinding { return engine.bindFileRules(f, &f.syntax, bothPasses) }
  bare := testing.AllocsPerRun(10, func() { bind() })
  whole := testing.AllocsPerRun(10, func() {
    binding := bind()
    for i := range bound {
      binding.context(&bound[i])
    }
  })
  if allocated := whole - bare; allocated >= count/4 {
    t.Errorf("%d Contexts took %.0f allocations, want fewer than %d", count, allocated, count/4)
  }
}
