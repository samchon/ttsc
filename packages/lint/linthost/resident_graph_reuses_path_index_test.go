package linthost

import (
  "path/filepath"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// TestResidentGraphReusesPathIndex verifies that a batch of in-place edits
// updates the existing path index and invalidates both dependency closures.
//
//  1. Load two leaves, their importer and an unrelated module.
//  2. Replace both leaves before advancing the graph.
//  3. Check the retained index, importer and unrelated module.
//  4. Change an import and verify the replacement graph on the next edit.
//
// @evidence contracts/testing.md#behavioral-verification Advances a resident graph over actual Program updates and observes the affected set and the original path index.
// @evidence contracts/testing.md#independent-expectations The authored imports determine the closures. The original map must point at both new sources to demonstrate in-place reuse.
// @evidence contracts/testing.md#distinguishing-cases Two edits share an importer. Removing one dependency separates their closures. The serve test covers global invalidation.
// @evidence contracts/testing.md#execution-ownership The lint host owns the temporary Program and graph. No daemon or watcher is required.
func TestResidentGraphReusesPathIndex(t *testing.T) {
  root := realProjectPath(t.TempDir())
  writeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"noLib":true}}`)
  a, b := filepath.Join(root, "a.ts"), filepath.Join(root, "b.ts")
  main, other := filepath.Join(root, "main.ts"), filepath.Join(root, "other.ts")
  for _, path := range []string{a, b, other} {
    writeFile(t, path, "export const value = 1;")
  }
  writeFile(t, main, `import "./a"; import "./b";`)
  p, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 || p == nil {
    t.Fatalf("load: %v, diagnostics: %v", err, diagnostics)
  }
  defer p.close()
  var graph residentProgramGraph
  graph.update(programGeneration{program: p.tsProgram})
  index := graph.nodes
  for _, path := range []string{a, b} {
    writeFile(t, path, "export const value = 2;")
    if !p.applyChange(path) {
      t.Fatal("expected in-place replacement")
    }
  }
  affected := graph.update(programGeneration{program: p.tsProgram})
  for _, path := range []string{a, b, main} {
    file := p.sourceFileByPath(path)
    if !affected.contains(file) || affected.contains(p.sourceFileByPath(other)) {
      t.Fatalf("unexpected dependency closure for %s", path)
    }
    if index[shimcompiler.ProgramPathKey(p.tsProgram, file.FileName())].file != file {
      t.Fatalf("original index did not advance at %s", path)
    }
  }
  writeFile(t, main, `import "./b";`)
  p.applyChange(main)
  graph.update(programGeneration{program: p.tsProgram})
  writeFile(t, a, "export const value = 3;")
  if !p.applyChange(a) {
    t.Fatal("expected another in-place replacement")
  }
  affected = graph.update(programGeneration{program: p.tsProgram})
  if !affected.contains(p.sourceFileByPath(a)) || affected.contains(p.sourceFileByPath(main)) {
    t.Fatal("removed import still invalidated the importer")
  }
}
