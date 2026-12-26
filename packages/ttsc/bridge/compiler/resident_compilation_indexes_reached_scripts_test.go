package compiler

import (
  "fmt"
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/parser"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// TestResidentCompilationIndexesReachedScripts verifies that script scheduling
// visits only the paths found by the dependency walk (samchon/ttsc#3094).
//
//  1. Reach two scripts, a declaration, a missing path and an alias.
//  2. Add unrelated scripts and require the same five lookups.
//  3. Reach global scope and require every script once without path lookups.
//
// @evidence contracts/testing.md#behavioral-verification The production selector receives parsed files and counted access to their indexes.
// @evidence contracts/testing.md#independent-expectations The authored paths specify the two scripts. The alias is a second key for the first script.
// @evidence contracts/testing.md#distinguishing-cases Unrelated files enter only the global result. Declarations and missing paths never enter it.
// @evidence contracts/testing.md#execution-ownership Only the unit owns the files, indexes and counters. No host or process is started.
func TestResidentCompilationIndexesReachedScripts(t *testing.T) {
  for _, count := range []int{0, 256} {
    p := &scriptIndex{files: make(map[tspath.PathKey]*ast.SourceFile)}
    add := func(name string) {
      opts := ast.SourceFileParseOptions{FileName: tspath.RootedFilePathFromAbsolute(name), PathKey: tspath.PathKey(name)}
      file := parser.ParseSourceFile(opts, "export {};", core.ScriptKindTS)
      p.files[file.PathKey()] = file
      p.list = append(p.list, file)
    }
    add("/a.ts")
    add("/b.ts")
    add("/types.d.ts")
    p.files["/alias.ts"] = p.files["/a.ts"]
    want := []tspath.PathKey{"/a.ts", "/b.ts"}
    for i := range count {
      name := fmt.Sprintf("/other%d.ts", i)
      add(name)
      want = append(want, tspath.PathKey(name))
    }
    reached := map[tspath.PathKey]struct{}{"/a.ts": {}, "/b.ts": {}, "/types.d.ts": {}, "/removed.ts": {}, "/alias.ts": {}}
    var got []tspath.PathKey
    mark := func(path tspath.PathKey) { got = append(got, path) }
    forEachReachedScript(p, reached, false, mark)
    slices.Sort(got)
    if !slices.Equal(got, want[:2]) {
      t.Errorf("reached scripts: %v", got)
    }
    if p.scans != 0 || p.lookups != 5 {
      t.Errorf("sparse scheduling scanned %d lists and looked up %d paths with %d unrelated files", p.scans, p.lookups, count)
    }
    p.scans, p.lookups, got = 0, 0, nil
    forEachReachedScript(p, reached, true, mark)
    if p.scans != 1 || p.lookups != 0 || !slices.Equal(got, want) {
      t.Errorf("global scheduling: %d scans, %d lookups, scripts %v", p.scans, p.lookups, got)
    }
  }
}

type scriptIndex struct {
  files          map[tspath.PathKey]*ast.SourceFile
  list           []*ast.SourceFile
  scans, lookups int
}

func (p *scriptIndex) GetSourceFiles() []*ast.SourceFile {
  p.scans++
  return p.list
}

func (p *scriptIndex) GetSourceFileByPath(path tspath.PathKey) *ast.SourceFile {
  p.lookups++
  return p.files[path]
}
