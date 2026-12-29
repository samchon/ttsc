package linthost

import (
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestLintPackagesAllocateByBatch verifies the scheduler avoids one allocation
// per file when no rule needs to run (#3302).
//
//  1. Compare one and 128 ignored, clean and reporting files on one worker.
//  2. Overwrite the returned slice and require the cached findings in order.
//  3. Mix a fresh walk with hits, nil sources and an empty package.
//
// @evidence contracts/testing.md#behavioral-verification The scheduler reads resident entries and runs an AST rule on the uncached source.
// @evidence contracts/testing.md#independent-expectations One package needs one batch and at most one result slice. The authored findings follow source order and then cache scope.
// @evidence contracts/testing.md#distinguishing-cases Clean hits isolate work storage. Reporting hits also expose intermediate result copies. Empty and mixed packages separate their output ranges.
// @evidence contracts/testing.md#execution-ownership This Go unit measures allocations sequentially over virtual sources. The mixed case runs the scheduler with multiple workers.
func TestLintPackagesAllocateByBatch(t *testing.T) {
  files := passFiles(t, "batch", 129, "export const value = 1;\n")
  engine := newPassRuleEngine(t, &passRule{
    name: "test/batch", scope: publicrule.FileCacheAST,
    check: func(ctx *Context, node *shimast.Node) { ctx.Report(node, "fresh") },
  })
  cache, cycle := &residentFileLintCache{}, &cycleMemo{}
  cache.prepare(engine, "")
  for _, kind := range []string{"ignored", "clean", "reporting"} {
    var want []*Finding
    for _, file := range files[:128] {
      entry := cachedFileLint{ignored: kind == "ignored"}
      if kind == "reporting" {
        ast, types, observed := &Finding{File: file}, &Finding{File: file}, &Finding{File: file}
        entry.astFindings = []*Finding{ast}
        entry.hasTypeRules, entry.typeFindingsValid = true, true
        entry.typeFindings = []*Finding{types}
        entry.hasObservedRules = true
        entry.observedIndex = cycle.importTargets()
        entry.observedFindings = []*Finding{observed}
        want = append(want, ast, types, observed)
      }
      cache.store(file, entry)
    }
    measure := func(count int) float64 {
      lint := &packageLint{engine: engine, files: files[:count], cache: cache, cycle: cycle}
      batch := []*packageLint{lint}
      var got [][]*Finding
      allocations := testing.AllocsPerRun(10, func() { got = lintPackages(batch, 1) })
      if len(got) != 1 || !slices.Equal(got[0], want[:min(len(want), 3*count)]) || lint.linted.Load() != 0 {
        t.Errorf("%s: expected cached results for %d files", kind, count)
      }
      for _, findings := range got {
        clear(findings)
      }
      return allocations
    }
    one, many := measure(1), measure(128)
    // The work array and result slice may leave the stack at larger sizes.
    if many > one+2 {
      t.Errorf("warm scheduler allocations grew with file count (%s): %.0f for one, %.0f for 128", kind, one, many)
    }
    if kind != "reporting" {
      continue
    }
    first := &packageLint{engine: engine, files: []*shimast.SourceFile{nil, files[1], files[128], nil, files[0]}, cache: cache, cycle: cycle}
    last := &packageLint{engine: engine, files: files[2:3], cache: cache, cycle: cycle}
    got := lintPackages([]*packageLint{first, {}, last}, 3)
    if len(got) != 3 || len(got[0]) != 7 || !slices.Equal(got[0][:3], want[3:6]) ||
      got[0][3].File != files[128] || got[0][3].Message != "fresh" ||
      !slices.Equal(got[0][4:], want[:3]) || got[1] != nil || !slices.Equal(got[2], want[6:9]) ||
      first.linted.Load() != 1 || last.linted.Load() != 0 {
      t.Error("mixed batch lost package boundaries, file order or cached findings")
    }
    first.only = uncacheableScope
    if got := lintPackages([]*packageLint{first}, 1); len(got) != 1 || len(got[0]) != 0 {
      t.Error("a restricted walk returned cached findings from other scopes")
    }
  }
}
