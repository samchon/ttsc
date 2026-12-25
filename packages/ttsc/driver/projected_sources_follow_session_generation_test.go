package driver

import (
  "slices"
  "testing"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestProjectedSourcesFollowSessionGeneration verifies that a caller owns its
// list and that only a new generation retires the answer (samchon/ttsc#3148).
//
//  1. Project two files and clear the returned slice.
//  2. Read again and save the same text without projecting again.
//  3. Edit one body without manually resetting the projection and compare
//     both trees with those returned before the edit.
//
// @evidence contracts/testing.md#behavioral-verification Program.SourceFiles publishes a plugin's distinct trees across direct Session edits.
// @evidence contracts/testing.md#independent-expectations Both original references survive a caller write and an equal save. Only the edited source needs a new tree.
// @evidence contracts/testing.md#distinguishing-cases The caller mutates slots, never ASTs. The same member receives an unchanged save and a changed one.
// @evidence contracts/testing.md#execution-ownership The test owns an in-memory project, projecting plugin and closed-on-return Session.
func TestProjectedSourcesFollowSessionGeneration(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  write("src/kept.ts", "export const kept = 1;")
  const initial = "export const edited = 1;"
  edited := write("src/edited.ts", initial)
  var trees []weak.Pointer[shimast.SourceFile]
  session := openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &[]PluginEntry{
    {Name: "projecting", Stage: "transform", Plugin: treeProjection{complete: true, trees: &trees}},
  }})
  defer session.Close()
  program := session.Program()
  index := slices.Index(program.sourceFilesRaw(), session.sourceFile(edited))
  program.sourceInputs, program.sourceTransforms = program.inputObserver, program.plugins.sourceTransforms()
  files := program.SourceFiles()
  if index < 0 || len(files) != 2 || len(trees) != 2 {
    t.Fatalf("initial index=%d files=%d trees=%d", index, len(files), len(trees))
  }
  original := slices.Clone(files)
  clear(files)
  if !slices.Equal(program.SourceFiles(), original) {
    t.Error("caller cleared the cached projection")
  }
  copy(files, original)
  if !session.Apply(edited, initial) || !slices.Equal(program.SourceFiles(), original) || len(trees) != 2 {
    t.Fatal("equal save changed the projection")
  }
  if !session.Apply(edited, "export const edited = 2;") {
    t.Fatal("body edit rebuilt the graph")
  }
  next := program.SourceFiles()
  if len(next) != 2 || len(trees) != 3 || next[index] != trees[2].Value() || next[1-index] != original[1-index] {
    t.Errorf("direct edit published %d files after %d projections, want 2 and 3", len(next), len(trees))
  }
  if !slices.Equal(next, program.SourceFiles()) || !slices.Equal(files, original) {
    t.Error("enumeration changed a published list")
  }
}
