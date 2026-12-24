package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestContributorTypeAwareMarkerKeepsChecker verifies a contributor whose
// `rule.TypeAwareRule` marker returns true stays on the checker path.
//
// This is the negative twin of TestContributorAstOnlyMarkerSkipsStandaloneChecker:
// the contributor must behave exactly as if it had not implemented the marker
// at all. It covers the documented "returning true is equivalent to not
// implementing" boundary so an explicit true can never be misread as an opt-out.
//
// 1. Inspect a contributor whose marker returns true and wrap it.
// 2. Ask the internal checker gate about the wrapped rule.
// 3. Assert the rule is still treated as type-aware.
// 4. Declare every cache scope with and without the checker, and require that a
// type-aware rule never keeps the AST scope, whose findings would outlive a
// change of another file.
//
// @evidence contracts/testing.md#behavioral-verification Actual inspection and adapter metadata preserve an explicit true NeedsTypeChecker marker; both adapter and checker gate continue requiring type-aware execution.
// @evidence contracts/testing.md#independent-expectations The authored true marker independently requires both Boolean decisions, preventing explicit opt-in from being misread as an AST-only opt-out.
// @evidence contracts/testing.md#distinguishing-cases Explicit true contrasts with the false-marker sibling; this decision-only unit does not claim that default marker absence or actual checker construction ran.
// @evidence contracts/testing.md#execution-ownership Real contributor metadata inspection and the owning checker gate execute in-process without allocating a Program, invoking a native build, installing consumers or probing source interfaces.
func TestContributorTypeAwareMarkerKeepsChecker(t *testing.T) {
  metadata, err := inspectContributor(contributorTypeAwareMarkerRule{})
  if err != nil {
    t.Fatalf("unexpected contributor inspection error: %v", err)
  }
  adapter := newContributorAdapter(metadata)
  if !adapter.NeedsTypeChecker() {
    t.Fatal("contributor with NeedsTypeChecker() == true was treated as AST-only")
  }
  if !ruleNeedsTypeChecker(adapter) {
    t.Fatal("contributor with an explicit type-aware marker did not request a checker")
  }

  const undeclared = publicrule.FileCacheScope(9)
  for _, row := range []struct {
    typed          bool
    declared, want publicrule.FileCacheScope
  }{
    {typed: true, declared: publicrule.FileCacheAST, want: publicrule.FileCacheNone},
    {typed: true, declared: publicrule.FileCacheTypes, want: publicrule.FileCacheTypes},
    {typed: true, declared: publicrule.FileCacheNone, want: publicrule.FileCacheNone},
    {typed: true, declared: undeclared, want: publicrule.FileCacheNone},
    {typed: false, declared: publicrule.FileCacheAST, want: publicrule.FileCacheAST},
    {typed: false, declared: publicrule.FileCacheTypes, want: publicrule.FileCacheTypes},
    {typed: false, declared: publicrule.FileCacheNone, want: publicrule.FileCacheNone},
    {typed: false, declared: undeclared, want: publicrule.FileCacheNone},
  } {
    metadata, err := inspectContributor(contributorScopedRule{typed: row.typed, scope: row.declared})
    if err != nil {
      t.Fatal(err)
    }
    if got := ruleFileCacheScope(metadata.name, newContributorAdapter(metadata)); got != row.want {
      t.Errorf("type-aware %v with scope %d is cached as %d, want %d", row.typed, row.declared, got, row.want)
    }
  }
}

// contributorScopedRule declares its checker need and cache scope as given.
type contributorScopedRule struct {
  contributorTypeAwareMarkerRule
  typed bool
  scope publicrule.FileCacheScope
}

func (r contributorScopedRule) NeedsTypeChecker() bool                    { return r.typed }
func (r contributorScopedRule) FileCacheScope() publicrule.FileCacheScope { return r.scope }

// contributorTypeAwareMarkerRule implements the marker but returns true, which
// must behave identically to omitting the marker.
type contributorTypeAwareMarkerRule struct{}

func (contributorTypeAwareMarkerRule) Name() string { return "demo/type-aware-marker" }
func (contributorTypeAwareMarkerRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (contributorTypeAwareMarkerRule) Check(*publicrule.Context, *shimast.Node) {}
func (contributorTypeAwareMarkerRule) NeedsTypeChecker() bool                   { return true }
