package linthost

import (
  "fmt"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestLintPackagesKeepTheOrderOfOneWalk verifies splitting a file's rules into
// two walks changes neither the findings nor their order (#2172).
//
//  1. Lint files whose syntax and type-aware rules report on the same nodes,
//     with inline directives, with one walk per file and with two.
//  2. Require the authored order in the first file, and the same findings in
//     both modes, for a run without a cache, a filling run and a cached run.
//  3. Panic in a rule of either walk, and require one failure finding and no
//     cached result.
//
// @evidence contracts/testing.md#behavioral-verification The engine's scheduler, directives and resident cache process real parsed files in both modes.
// @evidence contracts/testing.md#independent-expectations The authored order follows from the source text and the rule names; the panicking cases name their single failure.
// @evidence contracts/testing.md#distinguishing-cases Alternating syntax and typed rules on one node, rules in all three cache scopes, directives for each walk and a panic in each walk would expose a wrong merge.
// @evidence contracts/testing.md#execution-ownership Parsed virtual files and zero-value checkers need no Program or process.
func TestLintPackagesKeepTheOrderOfOneWalk(t *testing.T) {
  files := passFiles(t, "order", 24, "alpha;\nbeta;\n// eslint-disable-next-line test/order-b, test/order-c\ngamma;\n")
  panicIn := ""
  rule := func(name string, typed bool, scope publicrule.FileCacheScope) *passRule {
    return &passRule{name: name, typed: typed, scope: scope, kinds: []shimast.Kind{shimast.KindIdentifier}, check: func(ctx *Context, node *shimast.Node) {
      if panicIn == name && ctx.File == files[0] {
        panic("authored")
      }
      ctx.Report(node, node.Text())
    }}
  }
  engine := newPassRuleEngine(t,
    rule("test/order-a", false, publicrule.FileCacheAST),
    rule("test/order-b", true, publicrule.FileCacheTypes),
    rule("test/order-c", false, publicrule.FileCacheNone),
    rule("test/order-d", true, publicrule.FileCacheNone),
    rule("test/order-e", false, publicrule.FileCacheTypes),
  )
  pool := newLeasePool(3, files)
  run := func(inOrder bool, cache *residentFileLintCache, affected affectedFileSet) []string {
    checkers := pool.fileCheckers()
    checkers.inOrder = inOrder
    var lines []string
    for _, finding := range lintPackages([]*packageLint{{
      engine: engine, files: files, checkers: checkers, cache: cache, affected: affected, cycle: &cycleMemo{},
    }}, 8)[0] {
      lines = append(lines, fmt.Sprintf("%s %s %s", finding.File.FileName(), finding.Message, finding.Rule[len("test/order-"):]))
    }
    return lines
  }
  of := func(entries ...string) []string {
    lines := make([]string, len(entries))
    for i, entry := range entries {
      lines[i] = string(files[0].FileName()) + " " + entry
    }
    return lines
  }
  for _, c := range []struct {
    name  string
    cache *residentFileLintCache
    want  []string
  }{
    {"without a cache", nil, of(
      "alpha a", "alpha b", "alpha c", "alpha d", "alpha e",
      "beta a", "beta b", "beta c", "beta d", "beta e",
      "gamma a", "gamma d", "gamma e",
    )},
    {"with a cache", &residentFileLintCache{}, of(
      "alpha a", "beta a", "gamma a",
      "alpha b", "alpha e", "beta b", "beta e", "gamma e",
      "alpha c", "alpha d", "beta c", "beta d", "gamma d",
    )},
  } {
    for _, inOrder := range []bool{true, false} {
      cycles := []affectedFileSet{allFilesAffected()}
      if c.cache != nil {
        c.cache.clear()
        c.cache.prepare(engine, "")
        cycles = append(cycles, affectedFileSet{}, allFilesAffected())
      }
      for cycle, affected := range cycles {
        got := run(inOrder, c.cache, affected)
        if len(got) != len(files)*len(c.want) || !slices.Equal(got[:len(c.want)], c.want) {
          t.Fatalf("%s, one walk %v, cycle %d: %d findings start with %v, want %v", c.name, inOrder, cycle, len(got), got[:min(len(got), len(c.want))], c.want)
        }
        for i, line := range got {
          if file := string(files[i/len(c.want)].FileName()); line[:len(file)] != file {
            t.Fatalf("%s, one walk %v, cycle %d: finding %d is %q, want file %s", c.name, inOrder, cycle, i, line, file)
          }
        }
      }
    }
  }
  for _, name := range []string{"test/order-a", "test/order-d"} {
    for _, inOrder := range []bool{true, false} {
      panicIn = name
      cache := &residentFileLintCache{}
      cache.prepare(engine, "")
      findings := lintPackages([]*packageLint{{
        engine: engine, files: files, cache: cache, affected: allFilesAffected(), cycle: &cycleMemo{},
        checkers: func() fileCheckers { c := pool.fileCheckers(); c.inOrder = inOrder; return c }(),
      }}, 8)[0]
      failures := 0
      for _, finding := range findings {
        if finding.engineFailure {
          failures++
        }
      }
      if _, stored := cache.lookup(files[0]); failures != 1 || stored || cache.size() != len(files)-1 {
        t.Fatalf("panic in %s, one walk %v: %d failures, stored %v, %d entries", name, inOrder, failures, stored, cache.size())
      }
    }
  }
}
