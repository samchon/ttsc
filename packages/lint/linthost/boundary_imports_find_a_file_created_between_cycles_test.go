package linthost

import (
  "path/filepath"
  "testing"
)

// TestBoundaryImportsFindAFileCreatedBetweenCycles verifies that a cycle finds
// the target of an import that the cycle before it missed, and that both
// spellings of its path share one classification.
//
// A cycle remembers where an import leads. An answer that outlived its cycle
// would keep a new file unknown. The compiler writes slashes where a probe of
// the file system returns the separator of the system, so two keys would
// classify each file twice.
//
//  1. Resolve a relative import whose target does not exist.
//  2. Create the target and resolve the import in the next cycle.
//  3. Classify the target by the path found and by the spelling of the compiler.
//
// @evidence contracts/testing.md#behavioral-verification resolveBoundaryImportCached and classifyBoundaryFileCached answer for a real directory, once per cycle memo.
// @evidence contracts/testing.md#independent-expectations The authored file exists only for the second cycle, and it lies below the pattern of one authored element.
// @evidence contracts/testing.md#distinguishing-cases The same import misses in the first cycle and leads to the file in the second. The two spellings differ on Windows alone.
// @evidence contracts/testing.md#execution-ownership The lint Go process reads one temporary directory. No Program is made and no process starts.
func TestBoundaryImportsFindAFileCreatedBetweenCycles(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "src", "app", "a.ts")
  target := filepath.Join(root, "src", "shared", "helper.ts")
  writeFile(t, source, "import '../shared/helper';\n")
  cycle := func() *Context {
    return &Context{CurrentDirectory: root, fileMemo: &fileMemo{}, cycleMemo: &cycleMemo{}}
  }
  if found, ok := resolveBoundaryImportCached(cycle(), source, "../shared/helper"); ok {
    t.Errorf("the first cycle finds %q before the file exists", found)
  }

  writeFile(t, target, "export const x = 1;\n")
  second := cycle()
  found, ok := resolveBoundaryImportCached(second, source, "../shared/helper")
  if !ok || filepath.Clean(found) != filepath.Clean(target) {
    t.Fatalf("the second cycle finds %q (%t), want %q", found, ok, target)
  }
  elements := compileBoundaryElements([]boundaryElement{{Type: "shared", Pattern: "src/shared/**"}})
  native := classifyBoundaryFileCached(second, elements, found)
  if native == nil || native.Type != "shared" {
    t.Fatalf("%q is classified as %+v, want the element shared", found, native)
  }
  if compiler := classifyBoundaryFileCached(second, elements, filepath.ToSlash(target)); compiler != native {
    t.Error("the spelling of the compiler has a classification of its own")
  }
}
