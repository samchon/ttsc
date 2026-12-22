package linthost

import (
  "encoding/json"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestBoundariesCycleMemoAndSharedElementsClassification verifies that boundary
// element classification shares one canonical elementsKey across distinct rules,
// per-cycle import resolution reflects on-disk file changes on the next cycle,
// and resident file cache reuses pure-AST boundary dependencies cleanly.
//
//  1. Compare elementsKey across distinct rule option payloads with identical vs altered elements.
//  2. Resolve a relative import across two cycles and check that the compiler
//     and filesystem spellings of the target share one classification.
//  3. Verify resident file cache retains resolved config and AST cache and prunes retired files.
//
// @evidence contracts/testing.md#behavioral-verification Exercises compileBoundaryElements, resolveBoundaryImportCached with cycleMemo, and lintPackages with residentFileLintCache.
// @evidence contracts/testing.md#independent-expectations SHA-256 element identity depends solely on element declarations; filesystem creation between cycles must become visible immediately when cycleMemo resets.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes identical elements under different policies, altered elements, absent vs newly created target files across cycles, and warm reuse vs pruning.
// @evidence contracts/testing.md#execution-ownership In-process Go unit test over a temporary directory without launching any external host or subprocess.
func TestBoundariesCycleMemoAndSharedElementsClassification(t *testing.T) {
  rawElements := []any{
    map[string]any{"type": "app", "pattern": "src/app/**"},
    map[string]any{"type": "shared", "pattern": "src/shared/**", "entry": []any{"index.ts"}, "private": []any{"internal/**"}},
  }
  rawElementTypes, err := json.Marshal(map[string]any{
    "elements": rawElements,
    "default":  "disallow",
    "rules":    []any{map[string]any{"from": "app", "allow": []any{"shared"}}},
  })
  if err != nil {
    t.Fatal(err)
  }
  rawNoPrivate, err := json.Marshal(map[string]any{
    "elements": rawElements,
  })
  if err != nil {
    t.Fatal(err)
  }
  rawDeps, err := json.Marshal(map[string]any{
    "elements": rawElements,
    "default":  "disallow",
    "policies": []any{map[string]any{"from": "app", "allow": "shared"}},
  })
  if err != nil {
    t.Fatal(err)
  }

  decA, err := boundariesOptionsCache.get(rawElementTypes)
  if err != nil {
    t.Fatal(err)
  }
  decB, err := boundariesOptionsCache.get(rawNoPrivate)
  if err != nil {
    t.Fatal(err)
  }
  decDeps, err := boundaryDependenciesOptionsCache.get(rawDeps)
  if err != nil {
    t.Fatal(err)
  }
  if decA.compiled.key == "" || decA.compiled.key != decB.compiled.key || decA.compiled.key != decDeps.compiled.key {
    t.Fatalf("expected identical elementsKey across boundary rules, got %q / %q / %q", decA.compiled.key, decB.compiled.key, decDeps.compiled.key)
  }

  altered := compileBoundaryElements([]boundaryElement{
    {Type: "app", Pattern: "src/app/**"},
    {Type: "shared", Pattern: "src/shared/**", Entry: boundaryStringList{"public.ts"}},
  })
  if altered.key == decA.compiled.key {
    t.Fatal("distinct element declarations collided on elementsKey")
  }

  // Per-cycle resolution memo must NOT leak stale negative results across cycles.
  root := t.TempDir()
  srcA := filepath.Join(root, "src", "app", "a.ts")
  target := filepath.Join(root, "src", "shared", "helper.ts")
  writeFile(t, srcA, "import '../shared/helper';\n")

  cycle1 := &cycleMemo{}
  ctx1 := &Context{CurrentDirectory: root, fileMemo: &fileMemo{}, cycleMemo: cycle1}
  if _, ok := resolveBoundaryImportCached(ctx1, srcA, "../shared/helper"); ok {
    t.Fatal("expected missing target to fail in cycle 1")
  }

  // Create target on disk before cycle 2.
  writeFile(t, target, "export const x = 1;\n")
  cycle2 := &cycleMemo{}
  ctx2 := &Context{CurrentDirectory: root, fileMemo: &fileMemo{}, cycleMemo: cycle2}
  resolvedPath, ok := resolveBoundaryImportCached(ctx2, srcA, "../shared/helper")
  if !ok || filepath.Clean(resolvedPath) != filepath.Clean(target) {
    t.Fatalf("cycle 2 did not observe newly created target: ok=%v path=%q want=%q", ok, resolvedPath, target)
  }
  native := classifyBoundaryFileCached(ctx2, decA.compiled, resolvedPath)
  compiler := classifyBoundaryFileCached(ctx2, decB.compiled, filepath.ToSlash(target))
  if native == nil || native.Type != "shared" || compiler != native {
    t.Fatal("the same target was classified separately for compiler and native separators")
  }

  // Verify residentFileLintCache retains resolved config and astCache and prunes cleanly.
  store, err := parseExternalConfigStore(map[string]any{
    "rules": map[string]any{
      "boundaries/element-types": []any{"error", map[string]any{
        "elements": rawElements,
        "default":  "disallow",
        "rules":    []any{map[string]any{"from": "app", "allow": []any{}}},
      }},
    },
  }, root)
  if err != nil {
    t.Fatal(err)
  }
  engine := NewEngineWithResolver(store)
  engine.SetCurrentDirectory(root)
  sf := parseTSFile(t, srcA, "import '../shared/helper';\n")
  cache := &residentFileLintCache{}
  cache.prepare(engine, root)

  targets := newImportTargets()
  lint := func(affected affectedFileSet) []*Finding {
    return lintPackages([]*packageLint{{
      engine: engine, files: []*shimast.SourceFile{sf}, currentDirectory: root,
      cache: cache, affected: affected, cycle: &cycleMemo{targets: targets},
    }}, 1)[0]
  }
  firstFindings := lint(allFilesAffected())
  if len(firstFindings) != 1 {
    t.Fatalf("cold run expected 1 boundary finding, got %d", len(firstFindings))
  }
  entry, ok := cache.lookup(sf)
  if !ok || !entry.hasObservedRules || entry.astCache == nil {
    t.Fatalf("expected cached entry with astCache and observed flag, got ok=%v entry=%+v", ok, entry)
  }
  if _, cachedDeps := entry.astCache.load(boundaryDepsMemoKey{}); !cachedDeps {
    t.Fatal("expected pure-AST boundary dependencies to be stored on cachedFileLint.astCache")
  }
  secondFindings := lint(affectedFileSet{})
  if len(secondFindings) != 1 {
    t.Fatalf("warm run expected 1 boundary finding, got %d", len(secondFindings))
  }
  if runs := cache.observedRuns.Load(); runs != 1 {
    t.Fatalf("two runs walked the file %d times for boundary rules, want 1", runs)
  }
  // A cycle can invalidate a file's types without linting the file, as after an
  // error. The next cycle no longer lists the file as affected.
  engine.observedReadsTypes = true
  cache.invalidateAffectedTypeFindings(affectedFileSet{files: map[*shimast.SourceFile]struct{}{sf: {}}})
  for _, run := range []string{"after its types moved", "with its types unchanged"} {
    if findings := lint(affectedFileSet{}); len(findings) != 1 {
      t.Fatalf("the run %s has %d boundary findings, want 1", run, len(findings))
    }
    if runs := cache.observedRuns.Load(); runs != 2 {
      t.Fatalf("the file was walked %d times by the run %s, want 2", runs, run)
    }
  }
  cache.prune(nil)
  if cache.size() != 0 {
    t.Fatalf("expected prune(nil) to drop all entries, size=%d", cache.size())
  }
}
