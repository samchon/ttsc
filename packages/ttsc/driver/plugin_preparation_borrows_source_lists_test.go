package driver

import (
  "fmt"
  "slices"
  "testing"
)

// TestPluginPreparationBorrowsSourceLists verifies that neither pass before
// a linked plugin builds a private list of every source (#3285).
//
//  1. Check one implementation and then 256, each project with a declaration.
//  2. Measure both preparation passes with no unresolved imports or re-exports.
//  3. Change the list a plugin receives and require the original order again.
//
// @evidence contracts/testing.md#behavioral-verification Real Programs run both preparation passes and dispatch a linked hook through SourceFiles.
// @evidence contracts/testing.md#independent-expectations With no imports to resolve or re-exports to remember, visiting more checked files needs no more allocations. Only the caller can reorder its list.
// @evidence contracts/testing.md#distinguishing-cases Varying the implementation count exposes growing lists. A declaration must stay out of both published lists. The unchecked import tests cover specifier rewrites.
// @evidence contracts/testing.md#execution-ownership This serial driver unit uses memory projects and measures warmed calls outside project loading and diagnostics.
func TestPluginPreparationBorrowsSourceLists(t *testing.T) {
  measure := func(count int) (float64, float64) {
    t.Helper()
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"declaration":true,"rootDir":"src","outDir":"dist","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
    write("src/types.d.ts", "export interface Shape {}")
    for i := range count {
      write(fmt.Sprintf("src/member%d.ts", i), "export const value = 1;")
    }
    entries := []PluginEntry{{Name: "hook", Stage: "transform", Plugin: planProgramHook{}}}
    session := openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &entries})
    defer session.Close()
    p := session.Program()
    if diagnostics := p.Diagnostics(); len(diagnostics) != 0 {
      t.Fatalf("unexpected diagnostics: %v", diagnostics)
    }
    if !p.HasLinkedProgramPlugins() || !p.TSProgram.Options().GetEmitDeclarations() || p.pluginsApplied {
      t.Fatal("expected a declaration emit with a pending Program hook")
    }
    imports := testing.AllocsPerRun(10, func() { p.resolveImports(false) })
    reexports := testing.AllocsPerRun(10, func() { p.resolveReexports()() })

    files := p.SourceFiles()
    if len(files) != count {
      t.Fatalf("listed %d implementations, want %d", len(files), count)
    }
    expected := slices.Clone(files)
    for _, file := range files {
      if file.IsDeclarationFile {
        t.Fatal("listed a declaration")
      }
    }
    clear(files)
    if !slices.Equal(p.SourceFiles(), expected) {
      t.Error("caller changed the next source list")
    }
    return imports, reexports
  }
  oneImport, oneExport := measure(1)
  manyImports, manyExports := measure(256)
  if manyImports > oneImport {
    t.Errorf("import preparation rebuilt the source list: %.0f allocations for one file, %.0f for 256", oneImport, manyImports)
  }
  if manyExports > oneExport {
    t.Errorf("re-export preparation rebuilt the source list: %.0f allocations for one file, %.0f for 256", oneExport, manyExports)
  }
}
