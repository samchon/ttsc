package linthost

import (
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestResidentCacheKeepsTheWalkOfABoundaryRule verifies that the resident host
// walks an unchanged file once for a boundary rule.
//
// The findings depend on where the imports of the file lead, and the imports
// follow from its tree alone. While no target moves, a new cycle needs no second
// walk. Neither do moved types, because the rule asks for none.
//
//  1. Lint one file cold and require its finding and its remembered imports.
//  2. Lint it unchanged, and once more after its types moved.
//  3. Require the finding each time and one walk in all.
//  4. Prune the cache without a file and require it to be empty.
//
// @evidence contracts/testing.md#behavioral-verification lintPackages runs a configured engine over one resident cache, whose walks and entries are read.
// @evidence contracts/testing.md#independent-expectations The authored import crosses the only policy in every cycle, and an unchanged tree needs one walk.
// @evidence contracts/testing.md#distinguishing-cases A cold run, an unchanged one and one with moved types stand beside a pruned cache.
// @evidence contracts/testing.md#execution-ownership The lint Go process reads one temporary directory. No Program is made and no process starts.
func TestResidentCacheKeepsTheWalkOfABoundaryRule(t *testing.T) {
  const text = "import '../shared/helper';\n"
  root := t.TempDir()
  source := filepath.Join(root, "src", "app", "a.ts")
  writeFile(t, source, text)
  writeFile(t, filepath.Join(root, "src", "shared", "helper.ts"), "export const x = 1;\n")
  store, err := parseExternalConfigStore(map[string]any{
    "rules": map[string]any{
      "boundaries/element-types": []any{"error", map[string]any{
        "elements": []any{
          map[string]any{"type": "app", "pattern": "src/app/**"},
          map[string]any{"type": "shared", "pattern": "src/shared/**"},
        },
        "default": "disallow",
        "rules":   []any{map[string]any{"from": "app", "allow": []any{}}},
      }},
    },
  }, root)
  if err != nil {
    t.Fatal(err)
  }
  engine := NewEngineWithResolver(store)
  engine.SetCurrentDirectory(root)
  file := parseTSFile(t, source, text)
  cache := &residentFileLintCache{}
  cache.prepare(engine, root)
  targets := newImportTargets()
  lint := func(label string, affected affectedFileSet) {
    t.Helper()
    findings := lintPackages([]*packageLint{{
      engine: engine, files: []*shimast.SourceFile{file}, currentDirectory: root,
      cache: cache, affected: affected, cycle: &cycleMemo{targets: targets},
    }}, 1)[0]
    if len(findings) != 1 {
      t.Errorf("the %s run has %d findings, want 1", label, len(findings))
    }
    if walks := cache.observedRuns.Load(); walks != 1 {
      t.Errorf("the file was walked %d times by the end of the %s run, want 1", walks, label)
    }
  }

  lint("cold", allFilesAffected())
  entry, ok := cache.lookup(file)
  if !ok || !entry.hasObservedRules || entry.astCache == nil {
    t.Fatalf("the cold run left no entry with the values of the tree: %t %+v", ok, entry)
  }
  if _, kept := entry.astCache.load(boundaryDepsMemoKey{}); !kept {
    t.Error("the imports of the file are not kept with its tree")
  }
  lint("unchanged", affectedFileSet{})
  cache.invalidateAffectedTypeFindings(affectedFileSet{files: map[*shimast.SourceFile]struct{}{file: {}}})
  lint("moved", allFilesAffected())

  cache.prune(nil)
  if size := cache.size(); size != 0 {
    t.Errorf("a cache pruned without a file holds %d entries", size)
  }
}
