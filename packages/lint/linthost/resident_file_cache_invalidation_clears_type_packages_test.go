package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestResidentFileCacheInvalidationClearsTypePackages verifies that invalidating
// cached type-scoped findings releases stale typePackages slices in both
// targeted and full-invalidation branches.
//
// @evidence contracts/testing.md#behavioral-verification Populates residentFileLintCache entries with typeFindings and typePackages, then calls invalidateAffectedTypeFindings for targeted and all-affected invalidations.
// @evidence contracts/testing.md#independent-expectations After type invalidation, typeFindingsValid must be false and both typeFindings and typePackages must be nil so no stale package answers remain retained.
// @evidence contracts/testing.md#distinguishing-cases Covers both targeted single-file invalidation and allFilesAffected invalidation, verifying untouched sibling entries retain their typePackages on targeted invalidation.
// @evidence contracts/testing.md#execution-ownership Pure in-process unit test over in-memory SourceFile values with no disk or process side effects.
func TestResidentFileCacheInvalidationClearsTypePackages(t *testing.T) {
  runBesideOthers(t)
  fileA := parseTSFile(t, "/virtual/resident_a.ts", "export const a = 1;\n")
  fileB := parseTSFile(t, "/virtual/resident_b.ts", "export const b = 2;\n")
  cache := &residentFileLintCache{}
  pkgs := []packageAnswer{{File: "/virtual/node_modules/pkg/index.d.ts", ID: "pkg/index.d.ts"}}
  cache.store(fileA, cachedFileLint{
    typeFindings:      []*Finding{{Rule: "test/type"}},
    typePackages:      pkgs,
    typeFindingsValid: true,
  })
  cache.store(fileB, cachedFileLint{
    typeFindings:      []*Finding{{Rule: "test/type"}},
    typePackages:      pkgs,
    typeFindingsValid: true,
  })

  // Targeted invalidation clears fileA's typePackages while preserving fileB's.
  cache.invalidateAffectedTypeFindings(affectedFileSet{files: map[*shimast.SourceFile]struct{}{fileA: {}}})
  entryA, okA := cache.lookup(fileA)
  entryB, okB := cache.lookup(fileB)
  if !okA || !okB {
    t.Fatalf("expected both entries to remain in cache")
  }
  if entryA.typeFindingsValid || entryA.typeFindings != nil || entryA.typePackages != nil {
    t.Errorf("targeted invalidation retained stale type state on fileA: valid=%v findings=%v packages=%v",
      entryA.typeFindingsValid, entryA.typeFindings, entryA.typePackages)
  }
  if !entryB.typeFindingsValid || len(entryB.typePackages) != 1 {
    t.Errorf("targeted invalidation unexpectedly disturbed fileB: valid=%v packages=%v",
      entryB.typeFindingsValid, entryB.typePackages)
  }

  // Full invalidation clears fileB's typePackages as well.
  cache.invalidateAffectedTypeFindings(allFilesAffected())
  entryB, _ = cache.lookup(fileB)
  if entryB.typeFindingsValid || entryB.typeFindings != nil || entryB.typePackages != nil {
    t.Errorf("full invalidation retained stale type state on fileB: valid=%v findings=%v packages=%v",
      entryB.typeFindingsValid, entryB.typeFindings, entryB.typePackages)
  }
}
