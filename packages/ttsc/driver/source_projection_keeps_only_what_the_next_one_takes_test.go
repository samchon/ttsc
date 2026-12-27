package driver

import (
  "runtime"
  "testing"
  "weak"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// treeProjection answers each file with a tree of its own.
type treeProjection struct {
  planProgramHook
  planCheckHook
  complete bool
  trees    *[]weak.Pointer[shimast.SourceFile]
}

func (p treeProjection) SourceTransform(ctx PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  if p.complete {
    ctx.ReportDependenciesComplete()
  }
  return func(*shimast.SourceFile) *shimast.SourceFile {
    tree := &shimast.SourceFile{}
    *p.trees = append(*p.trees, weak.Make(tree))
    return tree
  }, nil
}

// TestSourceProjectionKeepsOnlyWhatTheNextOneTakes verifies which trees and
// which compiler Program an idle projecting host keeps reachable.
//
// The trees of a plugin that projects every file again were held until the next
// answer, and the Program before an edit was held through the check of the one
// after it (samchon/ttsc#2789).
//
//  1. Project two files with a plugin that declares its dependencies complete and
//     with one that does not, then retire the answer: the first keeps both trees
//     and the second none. Ask again without an edit: only the second projects.
//  2. Edit one file: the previous Program is gone before anything is checked.
//  3. Project again: the first projects the edited file and the second both.
//
// @evidence contracts/testing.md#behavioral-verification Real Session generations are projected, retired and edited.
// @evidence contracts/testing.md#independent-expectations Reachability is the collector's own answer, and the counts follow from two files and one edit.
// @evidence contracts/testing.md#distinguishing-cases Reusable trees that must stay stand beside trees that must go.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over projects in memory; it starts no process. It runs alone, because the collector scans a preempted goroutine of another test without a stack map and can find a stale pointer there.
func TestSourceProjectionKeepsOnlyWhatTheNextOneTakes(t *testing.T) {
  for _, c := range []struct {
    name                  string
    complete              bool
    retained, reprojected int
  }{
    {name: "complete dependencies", complete: true, retained: 2, reprojected: 1},
    {name: "unknown dependencies", retained: 0, reprojected: 2},
  } {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", memoryConfig)
    write("src/kept.ts", "export const kept = 1;\n")
    edited := write("src/edited.ts", "export const edited = 1;\n")
    var trees []weak.Pointer[shimast.SourceFile]
    session := openResidentSession(t, root, LoadProgramOptions{LinkedPlugins: &[]PluginEntry{
      {Name: "projecting", Stage: "transform", Plugin: treeProjection{complete: c.complete, trees: &trees}},
    }})
    // A load projects only below a snapshot document; this one has none.
    program := session.Program()
    program.sourceInputs, program.sourceTransforms = program.inputObserver, program.plugins.sourceTransforms()

    if files := program.SourceFiles(); len(files) != 2 || len(trees) != 2 {
      t.Fatalf("%s: %d files gave %d trees", c.name, len(files), len(trees))
    }
    if err := program.ReleaseContentMappers(); err != nil {
      t.Fatal(err)
    }
    runtime.GC()
    retained := 0
    for _, tree := range trees {
      if tree.Value() != nil {
        retained++
      }
    }
    if retained != c.retained {
      t.Errorf("%s: an idle Program keeps %d trees, want %d", c.name, retained, c.retained)
    }

    trees = nil
    if files := program.SourceFiles(); len(files) != 2 || len(trees) != 2-c.retained {
      t.Errorf("%s: without an edit %d files gave %d new trees, want %d", c.name, len(files), len(trees), 2-c.retained)
    }
    program.ResetSourceProjection()

    previous := weak.Make(program.TSProgram)
    const text = "export const edited = 2;\n"
    if !session.Apply(edited, text) {
      t.Fatalf("%s: a body edit must update in place", c.name)
    }
    runtime.GC()
    if previous.Value() != nil {
      t.Errorf("%s: the Program before the edit is still held", c.name)
    }
    trees = nil
    if files := program.SourceFiles(); len(files) != 2 || len(trees) != c.reprojected {
      t.Errorf("%s: %d files gave %d new trees, want %d", c.name, len(files), len(trees), c.reprojected)
    }
    if err := session.Close(); err != nil {
      t.Fatal(err)
    }
  }
}
