package linthost

import (
  "maps"
  "strings"
  "sync/atomic"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// A test never changes the rules of the process. Its engine binds a registry of
// its own, from fixtureRegistry or contributedRegistry. A command finds its
// rules by name in the process, so a rule for one is declared as a package
// variable, and the test that owns it says what it does while it runs.

// fixtureRegistry returns a registry with the rules of the process and the
// given ones.
func fixtureRegistry(rules ...Rule) *ruleRegistry {
  own := newRuleRegistry()
  maps.Copy(own.rules, registered.rules)
  maps.Copy(own.projects, registered.projects)
  for _, rule := range rules {
    own.add(rule)
  }
  return own
}

// contributedRegistry returns a registry with the rules of the process and the
// given ones, which it installs as it does those of a contributor package.
func contributedRegistry(t *testing.T, files []publicrule.Rule, projects ...publicrule.ProjectRule) *ruleRegistry {
  t.Helper()
  own := fixtureRegistry()
  var refused strings.Builder
  own.installContributors(files, &refused)
  own.installProjectContributors(projects, &refused)
  if refused.Len() != 0 {
    t.Fatalf("the registry refused a rule of the test: %s", refused.String())
  }
  return own
}

// fixtureFileRule is a file rule that every command of the package can enable.
type fixtureFileRule struct {
  projectResultFileRuleTestDouble
  body atomic.Pointer[func(*publicrule.Context)]
}

// declareFileRule registers the rule. It belongs in the declaration of a
// package variable, because the registry closes before the first test.
func declareFileRule(rule projectResultFileRuleTestDouble) *fixtureFileRule {
  declared := &fixtureFileRule{projectResultFileRuleTestDouble: rule}
  publicrule.Register(declared)
  return declared
}

// checks makes the rule run check until the test ends.
func (r *fixtureFileRule) checks(t *testing.T, check func(*publicrule.Context)) {
  t.Helper()
  if !r.body.CompareAndSwap(nil, &check) {
    t.Fatalf("another running test uses the rule %q", r.name)
  }
  t.Cleanup(func() { r.body.Store(nil) })
}

func (r *fixtureFileRule) Check(ctx *publicrule.Context, _ *shimast.Node) {
  if check := r.body.Load(); check != nil {
    (*check)(ctx)
  }
}

// fixtureProjectRule is a project rule that every command of the package can
// enable.
type fixtureProjectRule struct {
  projectRuleTestDouble
  body atomic.Pointer[func(*publicrule.ProjectContext)]
}

// declareProjectRule registers the rule, as declareFileRule does.
func declareProjectRule(rule projectRuleTestDouble) *fixtureProjectRule {
  declared := &fixtureProjectRule{projectRuleTestDouble: rule}
  publicrule.RegisterProject(declared)
  return declared
}

// checks makes the rule run check until the test ends.
func (r *fixtureProjectRule) checks(t *testing.T, check func(*publicrule.ProjectContext)) {
  t.Helper()
  if !r.body.CompareAndSwap(nil, &check) {
    t.Fatalf("another running test uses the rule %q", r.name)
  }
  t.Cleanup(func() { r.body.Store(nil) })
}

func (r *fixtureProjectRule) Check(ctx *publicrule.ProjectContext) {
  if check := r.body.Load(); check != nil {
    (*check)(ctx)
  }
}

type projectRuleTestDouble struct {
  name  string
  check func(*publicrule.ProjectContext)
  // untyped declines the type checker.
  untyped bool
  // readsInputs says that the rule reads files through ctx.Inputs only.
  readsInputs bool
}

func (r projectRuleTestDouble) Name() string                 { return r.name }
func (r projectRuleTestDouble) NeedsTypeChecker() bool       { return !r.untyped }
func (r projectRuleTestDouble) UsesProjectInputReader() bool { return r.readsInputs }
func (r projectRuleTestDouble) Check(ctx *publicrule.ProjectContext) {
  if r.check != nil {
    r.check(ctx)
  }
}

type projectResultFileRuleTestDouble struct {
  name             string
  check            func(*publicrule.Context)
  scope            publicrule.FileCacheScope
  needsTypeChecker bool
  format           bool
}

func (r projectResultFileRuleTestDouble) Name() string { return r.name }
func (r projectResultFileRuleTestDouble) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (r projectResultFileRuleTestDouble) FileCacheScope() publicrule.FileCacheScope { return r.scope }
func (r projectResultFileRuleTestDouble) NeedsTypeChecker() bool                    { return r.needsTypeChecker }
func (r projectResultFileRuleTestDouble) IsFormat() bool                            { return r.format }
func (r projectResultFileRuleTestDouble) Check(ctx *publicrule.Context, _ *shimast.Node) {
  if r.check != nil {
    r.check(ctx)
  }
}
