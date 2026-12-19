package linthost

import (
  "fmt"
  "sync"
  "sync/atomic"
  "testing"
  "time"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// passRule is a file rule whose capabilities and check a case chooses.
type passRule struct {
  name  string
  kinds []shimast.Kind
  typed bool
  scope publicrule.FileCacheScope
  check func(*Context, *shimast.Node)
}

func (r *passRule) Name() string                              { return r.name }
func (r *passRule) Visits() []shimast.Kind                    { return r.kinds }
func (r *passRule) NeedsTypeChecker() bool                    { return r.typed }
func (r *passRule) fileCacheScope() publicrule.FileCacheScope { return r.scope }
func (r *passRule) Check(ctx *Context, node *shimast.Node)    { r.check(ctx, node) }

// newPassRuleEngine registers rules for one test and enables them. A rule
// without kinds visits the SourceFile.
func newPassRuleEngine(t *testing.T, rules ...*passRule) *Engine {
  t.Helper()
  config := RuleConfig{}
  for _, rule := range rules {
    if LookupRule(rule.name) != nil {
      t.Fatalf("test rule %q already registered", rule.name)
    }
    if rule.kinds == nil {
      rule.kinds = []shimast.Kind{shimast.KindSourceFile}
    }
    registered.rules[rule.name] = rule
    t.Cleanup(func() { delete(registered.rules, rule.name) })
    config[rule.name] = SeverityError
  }
  engine := NewEngine(config)
  if err := engine.ConfigError(); err != nil {
    t.Fatal(err)
  }
  return engine
}

// leasePool lends one of several checkers per file, as the compiler's pool
// does, and counts the leases.
type leasePool struct {
  checkers []*shimchecker.Checker
  locks    []sync.Mutex
  owners   map[*shimast.SourceFile]int
  leases   atomic.Int64
  held     atomic.Int64
}

func newLeasePool(count int, files []*shimast.SourceFile) *leasePool {
  pool := &leasePool{locks: make([]sync.Mutex, count), owners: map[*shimast.SourceFile]int{}}
  for range count {
    pool.checkers = append(pool.checkers, new(shimchecker.Checker))
  }
  for i, file := range files {
    pool.owners[file] = i % count
  }
  return pool
}

func (p *leasePool) fileCheckers() fileCheckers {
  return fileCheckers{
    owner: func(file *shimast.SourceFile) *shimchecker.Checker { return p.checkers[p.owners[file]] },
    borrow: func(file *shimast.SourceFile) (*shimchecker.Checker, func()) {
      owner := p.owners[file]
      p.locks[owner].Lock()
      p.leases.Add(1)
      p.held.Add(1)
      return p.checkers[owner], func() {
        p.held.Add(-1)
        p.locks[owner].Unlock()
      }
    },
  }
}

func passFiles(t *testing.T, prefix string, count int, text string) []*shimast.SourceFile {
  t.Helper()
  files := make([]*shimast.SourceFile, count)
  for i := range files {
    files[i] = parseTSFile(t, fmt.Sprintf("/virtual/%s%d.ts", prefix, i), text)
  }
  return files
}

// awaitPass waits for signal, or reports that the awaited work never ran.
func awaitPass(t *testing.T, signal <-chan struct{}, what string) {
  select {
  case <-signal:
  case <-time.After(30 * time.Second):
    t.Errorf("%s did not run", what)
  }
}
