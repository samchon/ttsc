package linthost

import (
  "fmt"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestResidentPruningSharesSourceMembership verifies that adding reached
// siblings does not allocate a new Program index for each cache.
//
//  1. Load a Program and seed the consumer and one sibling with live entries.
//  2. Require allocation-free warm cleanup for zero, one and sixteen siblings.
//  3. Replace a source at the same path and check every cache.
//  4. Drop all cached findings and check that cleanup releases the index.
//
// @evidence contracts/testing.md#behavioral-verification Runs the resident cleanup over an actual Program and measures its allocations and retained file identities.
// @evidence contracts/testing.md#independent-expectations Every cache sees the same Program. Replacing a file retires its original source pointer.
// @evidence contracts/testing.md#distinguishing-cases A consumer alone and one or sixteen siblings share the same generation. A later generation changes one source and retains another.
// @evidence contracts/testing.md#execution-ownership The Go unit owns its temporary source tree, Program and resident caches.
func TestResidentPruningSharesSourceMembership(t *testing.T) {
  root := realProjectPath(t.TempDir())
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true}}`)
  for i := range 64 {
    writeFile(t, filepath.Join(root, fmt.Sprintf("file%d.ts", i)), "export const value = 1;")
  }
  prog, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{forceNoEmit: true, process: fixtureProcess})
  if err != nil || len(diagnostics) != 0 || prog == nil {
    t.Fatalf("load: %v, diagnostics: %v", err, diagnostics)
  }
  defer prog.close()
  target := filepath.Join(root, "file0.ts")
  old := prog.sourceFileByPath(target)
  stable := prog.sourceFileByPath(filepath.Join(root, "file1.ts"))
  if old == nil || stable == nil {
    t.Fatal("missing fixture source")
  }
  entries := func() map[*shimast.SourceFile]cachedFileLint {
    return map[*shimast.SourceFile]cachedFileLint{old: {}, stable: {}}
  }
  state := LoadedProgramCheckState{siblings: make(map[string]*siblingLintState)}
  state.fileCache.entries = entries()
  reached := make(map[string]struct{})
  finish := func() {
    prog.reachedSiblings = reached
    state.finishLintCycle(prog)
  }
  measure := func(count int) float64 {
    for i := len(reached); i < count; i++ {
      key := fmt.Sprint(i)
      reached[key] = struct{}{}
      sibling := &siblingLintState{cachedValid: true, cachedFiles: []*shimast.SourceFile{old, stable}}
      sibling.fileCache.entries = entries()
      state.siblings[key] = sibling
    }
    return testing.AllocsPerRun(20, finish)
  }
  alone, one, many := measure(0), measure(1), measure(16)
  if alone != 0 || one != 0 || many != 0 {
    t.Fatalf("warm cleanup allocations with zero, one and sixteen siblings: %.0f, %.0f, %.0f", alone, one, many)
  }
  if len(state.siblings) != 16 {
    t.Fatal("cleanup dropped a reached sibling")
  }
  for _, sibling := range state.siblings {
    if !sibling.cachedValid || len(sibling.fileCache.entries) != 2 {
      t.Fatal("cleanup dropped live findings before the edit")
    }
  }
  writeFile(t, target, "export const value = 2;")
  if !prog.applyChange(target) || prog.sourceFileByPath(target) == old {
    t.Fatal("expected incremental source replacement")
  }
  finish()
  if len(state.siblings) != 16 {
    t.Fatal("source replacement dropped a reached sibling")
  }
  check := func(cache *residentFileLintCache) {
    if _, ok := cache.entries[stable]; !ok || len(cache.entries) != 1 {
      t.Fatal("only the unchanged source should remain")
    }
  }
  check(&state.fileCache)
  if len(state.sourceIndex) != 0 || state.sourceCount != len(prog.tsProgram.SourceFiles()) {
    t.Fatal("cleanup must retain only empty index storage")
  }
  for _, sibling := range state.siblings {
    check(&sibling.fileCache)
    if sibling.cachedValid || sibling.cachedFiles != nil {
      t.Fatal("whole sibling result retained a retired source")
    }
  }
  state.fileCache.clear()
  clear(reached)
  finish()
  if state.sourceIndex != nil || state.sourceCount != 0 || len(state.siblings) != 0 {
    t.Fatal("idle caches retained index storage or unreachable siblings")
  }
}
