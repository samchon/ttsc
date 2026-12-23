package driver

import "testing"

// TestEmitGenerationReadsWhatTheKeptProgramWasParsedFrom verifies an emit
// generation holds the texts its kept Program was checked with, although the
// disk moved in between.
//
// The generation read each source again. A file that changed after the check was
// then written unchecked, and one that also returned to its former text left
// that output with nothing to report it (samchon/ttsc#2882).
//
//  1. Load a Program with and without a plugin that changes trees, and with a
//     source preamble.
//  2. Change every source on the disk, and build the generation: each file has the
//     text of the kept Program, with the preamble once.
//  3. Apply one of the new texts to the kept Program: the next generation has it.
//
// @evidence contracts/testing.md#behavioral-verification EmitGeneration builds real generations over a disk that moved, and the texts of their files are read.
// @evidence contracts/testing.md#independent-expectations The authored texts say which one the kept Program was parsed from.
// @evidence contracts/testing.md#distinguishing-cases A source and a declaration file, with and without a tree-changing plugin and a preamble; an applied edit stands beside one that was not.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over projects in memory; no process starts.
func TestEmitGenerationReadsWhatTheKeptProgramWasParsedFrom(t *testing.T) {
  t.Parallel()
  changing := []PluginEntry{{Name: "changing", Stage: "transform", Plugin: planProgramHook{}}}
  for _, row := range []struct {
    name, preamble string
    plugins        []PluginEntry
  }{
    {"a tree-changing plugin", "", changing},
    {"a preamble", "// preamble\n", changing},
    {"no plugin", "", []PluginEntry{}},
  } {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"rootDir":"src","outDir":"dist","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
    const checkedIndex, movedIndex = "export const value = 1;\n", "export const value = 2;\n"
    const checkedShape, movedShape = "declare const shape: 1;\n", "declare const shape: 2;\n"
    index, shape := write("src/index.ts", checkedIndex), write("src/shape.d.ts", checkedShape)
    session := openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &row.plugins, ReadOnly: true, SourcePreamble: row.preamble})
    requireTexts := func(step, wantIndex string) {
      t.Helper()
      generation, err := session.Program().EmitGeneration()
      if err != nil {
        t.Fatalf("%s: %s: %v", row.name, step, err)
      }
      defer generation.Close()
      for file, want := range map[string]string{index: row.preamble + wantIndex, shape: checkedShape} {
        if held := generation.SourceFile(file); held == nil || held.Text() != want {
          t.Errorf("%s: %s: the generation does not hold %q for %s: %v", row.name, step, want, file, held)
        }
      }
    }
    write("src/index.ts", movedIndex)
    write("src/shape.d.ts", movedShape)
    requireTexts("after the disk moved", checkedIndex)
    session.Apply(index, movedIndex)
    requireTexts("after one edit was applied", movedIndex)
    if err := session.Close(); err != nil {
      t.Error(err)
    }
  }
}
