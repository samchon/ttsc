package linthost

import (
  "path/filepath"
  "testing"
  "unsafe"
)

// TestBoundariesClassifiedFilesShareTheirElement verifies the classification
// that a resident host keeps for a file refers to the configured element
// instead of copying it.
//
// The copies made each classification as large as a rule's Context. Both came
// from the same spans of the heap, where one kept classification held the whole
// span of the Contexts that died around it.
//
//  1. Classify two files of one element and one file of another.
//  2. Require each file's own place beside the type, entry and private patterns
//     of its element.
//  3. Require the classification to be smaller than the element it refers to.
//
// @evidence contracts/testing.md#behavioral-verification classifyBoundaryFileCompiled classifies authored paths by compiled elements, and the size is that of the value the classification cache keeps.
// @evidence contracts/testing.md#independent-expectations The authored patterns fix each file's type and place, and no copy of an element fits into less than the size of an element.
// @evidence contracts/testing.md#distinguishing-cases Two files of one element and one of another separate a declaration shared by its files from one that all files share.
// @evidence contracts/testing.md#execution-ownership Authored paths need no file, Program or process.
func TestBoundariesClassifiedFilesShareTheirElement(t *testing.T) {
  root := t.TempDir()
  elements := compileBoundaryElements([]boundaryElement{
    {Type: "feature", Pattern: "src/features/*/**", Entry: boundaryStringList{"index.ts"}, Private: boundaryStringList{"internal/**"}},
    {Type: "shared", Pattern: "src/shared/**"},
  }).elements
  for _, row := range []struct {
    file, kind, root, local string
    entries, privates       int
  }{
    {file: "src/features/a/index.ts", kind: "feature", root: "src/features/a", local: "index.ts", entries: 1, privates: 1},
    {file: "src/features/b/internal/x.ts", kind: "feature", root: "src/features/b", local: "internal/x.ts", entries: 1, privates: 1},
    {file: "src/shared/text.ts", kind: "shared", root: "src/shared", local: "text.ts"},
  } {
    file := classifyBoundaryFileCompiled(filepath.Join(root, filepath.FromSlash(row.file)), root, true, elements)
    if file == nil {
      t.Fatalf("%s belongs to no element", row.file)
    }
    want := normalizeBoundaryPath(filepath.Join(root, filepath.FromSlash(row.root)))
    if file.Type != row.kind || file.LocalPath != row.local || file.RootPath != want {
      t.Errorf("%s is %s of %s in %s, want %s of %s in %s", row.file, file.LocalPath, file.Type, file.RootPath, row.local, row.kind, want)
    }
    if len(file.Entry) != row.entries || len(file.Private) != row.privates {
      t.Errorf("%s has %d entry and %d private patterns, want %d and %d", row.file, len(file.Entry), len(file.Private), row.entries, row.privates)
    }
  }
  if kept, element := unsafe.Sizeof(boundaryFile{}), unsafe.Sizeof(boundaryElement{}); kept >= element {
    t.Errorf("a classification takes %d bytes, so it can hold a copy of its element of %d", kept, element)
  }
}
