package driver

import (
  "reflect"
  "slices"
  "testing"
  "unsafe"

  "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
)

// TestTransformGraphReadsTheReferencesTheDiagnosticsFound verifies that the
// graph of a checked resident generation asks no checker for references, and
// that it holds the edges of a cold load.
//
// Upstream computes the references of every file for the diagnostics. Asking
// again costs one visit of every ambient module per file for each edit.
//
//  1. Graph a resident Program before its diagnostics: every file is looked up.
//     Graph it after them: none is, and the edges are the same.
//  2. Edit the body of a module, remove its import, and turn a script into one
//     that declares another ambient module. After each edit, check and graph:
//     no file is looked up, and the edges equal those of a cold load. The last
//     edit gives a new edge to files that did not change.
//  3. Require every edge to hold the string of its target's own key, so no path
//     is converted once per edge.
//  4. Select the resolution tasks of one file: only its own imports are tasks,
//     and none for no file.
//
// @evidence contracts/testing.md#behavioral-verification A resident session is edited, checked and graphed beside cold loads of the same text.
// @evidence contracts/testing.md#independent-expectations A cold Program has no recorded references and asks a checker, so its edges are the oracle.
// @evidence contracts/testing.md#distinguishing-cases An unchecked Program, a kept structure, a moved import and a new ambient module take different paths; an augmentation, an extensionless path reference and a leaf file differ in their sets.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a project in memory; it closes every Program.
func TestTransformGraphReadsTheReferencesTheDiagnosticsFound(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  write("src/leaf.ts", "export interface Leaf { own: number }\n")
  write("src/user.ts", "import type { Leaf } from \"./leaf\";\nexport const user: Leaf = { own: 1, more: 2 };\n")
  write("src/augment.ts", "import \"./leaf\";\ndeclare module \"./leaf\" { interface Leaf { more: number } }\n")
  write("src/ambient.d.ts", "declare module \"ambient\" { export const value: number; }\n")
  write("src/script.ts", "/// <reference path=\"./shape\" />\nvar script: Shape = { side: 1 };\n")
  write("src/shape.ts", "interface Shape { side: number }\n")

  session := newIncrementalSession(t, root)
  t.Cleanup(func() { _ = session.Close() })
  // lookups graphs program and returns how many files asked a checker.
  lookups := func(program *Program) (*TransformGraph, int) {
    before := program.referenceLookups
    graph := NewTransformGraph(program, root)
    return graph, program.referenceLookups - before
  }
  unchecked, asked := lookups(session.Program())
  if asked != 6 || !slices.Equal(unchecked.Edges["src/leaf.ts"], []string{"src/ambient.d.ts"}) {
    t.Fatalf("before the diagnostics %d of 6 files were looked up, with the edges %v", asked, unchecked.Edges)
  }

  for _, step := range []struct{ name, file, text string }{
    {name: "the loaded project"},
    {"a body", "src/user.ts", "import type { Leaf } from \"./leaf\";\nexport const user: Leaf = { own: 3, more: 4 };\n"},
    {"a removed import", "src/user.ts", "export const user = 5;\n"},
    {"a new ambient module", "src/ambient.d.ts", "declare module \"ambient\" { export const value: number; }\ndeclare module \"another\" { export const other: number; }\n"},
    {"a script that becomes ambient", "src/shape.ts", "interface Shape { side: number }\ndeclare module \"shaped\" { export const shaped: number; }\n"},
  } {
    if step.file != "" {
      session.Apply(write(step.file, step.text), step.text)
    }
    program := session.Program()
    if diagnostics := program.Diagnostics(); len(diagnostics) != 0 {
      t.Fatalf("%s: %v", step.name, diagnostics)
    }
    graph, asked := lookups(program)
    if asked != 0 {
      t.Errorf("%s: %d files were looked up again", step.name, asked)
    }
    cold, _, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true, FS: residentDisk(root)})
    if err != nil || cold == nil {
      t.Fatalf("%s: cold load: %v", step.name, err)
    }
    want, _ := lookups(cold)
    _ = cold.Close()
    if !reflect.DeepEqual(graph.Edges, want.Edges) || !slices.Equal(graph.Globals, want.Globals) {
      t.Errorf("%s: edges %v and globals %v, cold %v and %v", step.name, graph.Edges, graph.Globals, want.Edges, want.Globals)
    }
    keys := map[string]*byte{}
    for key := range graph.Edges {
      keys[key] = unsafe.StringData(key)
    }
    for source, targets := range graph.Edges {
      for _, target := range targets {
        if keys[target] != unsafe.StringData(target) {
          t.Errorf("%s: the edge from %s to %s converted the path again", step.name, source, target)
        }
      }
    }
  }

  program := session.Program()
  augment, leaf := program.SourceFile(root+"/src/augment.ts"), program.SourceFile(root+"/src/leaf.ts")
  all := shimcompiler.ProgramResolutionTasks(program.TSProgram)
  selected := shimcompiler.SourceResolutionTasks(program.TSProgram, map[*ast.SourceFile]struct{}{augment: {}})
  if len(selected) == 0 || len(selected) != len(all) {
    t.Errorf("%d of %d tasks belong to the only importer", len(selected), len(all))
  }
  for _, task := range selected {
    if task.SourceFile != augment.FileName() || task.Name != "./leaf" {
      t.Errorf("a task of another file or import was selected: %s in %s", task.Name, task.SourceFile)
    }
  }
  for name, sources := range map[string]map[*ast.SourceFile]struct{}{"no file": {}, "a leaf file": {leaf: {}}} {
    if tasks := shimcompiler.SourceResolutionTasks(program.TSProgram, sources); len(tasks) != 0 {
      t.Errorf("%s has %d resolution tasks", name, len(tasks))
    }
  }
}
