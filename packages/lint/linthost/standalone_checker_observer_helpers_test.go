package linthost

import (
  "sync"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type standaloneCheckerObserver struct {
  mu     sync.Mutex
  format bool
  seen   []*shimchecker.Checker
  name   string
}

func (r *standaloneCheckerObserver) Name() string {
  if r.name != "" {
    return r.name
  }
  if r.format {
    return "demo/standalone-format-checker"
  }
  return "demo/standalone-lint-checker"
}

func (r *standaloneCheckerObserver) IsFormat() bool { return r.format }

func (*standaloneCheckerObserver) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (r *standaloneCheckerObserver) Check(ctx *publicrule.Context, _ *shimast.Node) {
  r.observe(ctx.Checker)
}

func (r *standaloneCheckerObserver) observe(checker *shimchecker.Checker) {
  r.mu.Lock()
  defer r.mu.Unlock()
  r.seen = append(r.seen, checker)
}

type directCheckerObserver struct{ standaloneCheckerObserver }

func (*directCheckerObserver) Name() string { return "demo/direct-standalone-checker" }

func (*directCheckerObserver) NeedsTypeChecker() bool { return true }

func (r *directCheckerObserver) Check(ctx *Context, _ *shimast.Node) {
  r.observe(ctx.Checker)
}

type astOnlyCheckerObserver struct{ directCheckerObserver }

func (*astOnlyCheckerObserver) Name() string { return "demo/ast-only-checker" }

func (*astOnlyCheckerObserver) NeedsTypeChecker() bool { return false }
