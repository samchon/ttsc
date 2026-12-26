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

// TestResidentCompilationVisitsOnlyReplacedSources verifies that a successful
// update needs no program scan to find its old declaration inputs (#3106).
//
//  1. Replace a body, reparse an equal text and keep unrelated files.
//  2. Supply the exact previous file and count list reads and path lookups.
//  3. Reload without that proof, adding a source and removing a global.
//
// @evidence contracts/testing.md#behavioral-verification The declaration selector receives parsed sources and counted program indexes.
// @evidence contracts/testing.md#independent-expectations Only one path has two distinct texts. The previous file object owns its earlier declaration.
// @evidence contracts/testing.md#distinguishing-cases A known replacement and a reload need the same old source but different index access. Equal texts, additions and removals supply none.
// @evidence contracts/testing.md#execution-ownership Both indexes and every parsed source belong to this unit.
func TestResidentCompilationVisitsOnlyReplacedSources(t *testing.T) {
  parse := func(name, text string) *ast.SourceFile {
    opts := ast.SourceFileParseOptions{FileName: tspath.RootedFilePathFromAbsolute(name), PathKey: tspath.PathKey(name)}
    return parser.ParseSourceFile(opts, text, core.ScriptKindTS)
  }
  for _, count := range []int{0, 256} {
    prior := &scriptIndex{files: make(map[tspath.PathKey]*ast.SourceFile)}
    current := &scriptIndex{}
    old := parse("/a.ts", "export const x: number = 1;")
    prior.files["/a.ts"] = old
    prior.files["/b.ts"] = parse("/b.ts", "export {};")
    current.list = []*ast.SourceFile{parse("/a.ts", "export const x: number = 2;"), parse("/b.ts", "export {};")}
    for i := range count {
      file := parse(fmt.Sprintf("/other%d.ts", i), "export {};")
      prior.files[file.PathKey()] = file
      current.list = append(current.list, file)
    }
    want := []*ast.SourceFile{old}
    if got := slices.Collect(replacedSources(current, prior, want)); !slices.Equal(got, want) {
      t.Error("replacement lost the old source")
    }
    if current.scans != 0 || prior.lookups != 0 {
      t.Errorf("replacement scanned %d lists and looked up %d paths with %d unrelated files", current.scans, prior.lookups, count)
    }
    current.scans, prior.lookups = 0, 0
    prior.files["/old.d.ts"] = parse("/old.d.ts", "declare const gone: string;")
    current.list = append(current.list, parse("/new.ts", "export {};"))
    if got := slices.Collect(replacedSources(current, prior, nil)); !slices.Equal(got, want) {
      t.Error("reload lost the old source")
    }
    if current.scans != 1 || prior.lookups != len(current.list) {
      t.Errorf("reload scanned %d lists and looked up %d paths", current.scans, prior.lookups)
    }
  }
}
