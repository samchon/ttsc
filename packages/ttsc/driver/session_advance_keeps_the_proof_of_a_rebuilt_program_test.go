package driver

import (
  "path/filepath"
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// countedProjection keeps every tree and counts the files it was asked for.
type countedProjection struct {
  planProgramHook
  planCheckHook
  files *int
}

func (p countedProjection) SourceTransform(ctx PluginContext) (func(*shimast.SourceFile) *shimast.SourceFile, error) {
  ctx.ReportDependenciesComplete()
  return func(file *shimast.SourceFile) *shimast.SourceFile {
    *p.files++
    return file
  }, nil
}

// TestSessionAdvanceKeepsTheProofOfARebuiltProgram verifies what a projecting
// Program answers after an edit that moved an import, under the document of the
// next invocation.
//
// The rebuilt Program asks neither its config nor the resolutions of unedited
// files again. An answer lost on the way leaves an input without a proof, so the
// client never reuses the output. A kept projection prints the old text.
//
//  1. Load, check, graph and project three modules under one document.
//  2. Move one module's import and advance under a second document: require one
//     read, one reconstruction and one projected file with the new text.
//  3. Require the updated graph to state the inputs and proofs of a cold load, to
//     name the second document, and that the document's own answers are released.
//  4. Load again over the unchanged disk with the advanced Program as the lender:
//     require its compiler Program and checked result, and the same graph.
//
// @evidence contracts/testing.md#behavioral-verification Session.AdvanceContent moves a loaded Program over files on disk; its sources and its updated graph are read back.
// @evidence contracts/testing.md#independent-expectations A cold load of the edited disk states every input and proof, and the counts follow from one edited file.
// @evidence contracts/testing.md#distinguishing-cases The config, the edited importer and an unedited importer each lose their proof in another way, and an unmoved projection keeps the old text.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a small project on disk, because AdvanceContent reads the real disk. It starts no process.
func TestSessionAdvanceKeepsTheProofOfARebuiltProgram(t *testing.T) {
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
  one := write("src/one.ts", "export const one = 1;\n")
  write("src/two.ts", "export const two = 2;\n")
  write("src/three.ts", "import { two } from \"./two\";\nexport const three = two;\n")
  documents := residentFixtureWriter(t, t.TempDir())
  document := func(id string) string {
    return documents(id+".json", `{"version":1,"id":"`+id+`","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`)
  }
  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "0")
  projected := 0
  open := func(id string, lender *Program) *Session {
    t.Helper()
    t.Setenv("TTSC_COMPILATION_SNAPSHOT", document(id))
    session := openResidentSession(t, root, LoadProgramOptions{SourceOutput: true, LendFrom: lender, LinkedPlugins: &[]PluginEntry{
      {Name: "projecting", Stage: "transform", Plugin: countedProjection{files: &projected}},
    }})
    t.Cleanup(func() { _ = session.Close() })
    if loaded := session.Program(); lender != nil && (loaded.TSProgram != lender.TSProgram || loaded.wholeDiagnosticsOf != loaded.TSProgram) {
      t.Errorf("%s: a load over equal inputs compiled or checked the project again", id)
    }
    if diagnostics := session.Program().Diagnostics(); len(diagnostics) != 0 {
      t.Fatalf("%s: %v", id, diagnostics)
    }
    return session
  }
  text := func(program *Program) string {
    t.Helper()
    for _, file := range program.SourceFiles() {
      if filepath.Base(string(file.FileName())) == "one.ts" {
        return file.Text()
      }
    }
    t.Fatal("one.ts left the Program")
    return ""
  }

  session := open("first", nil)
  program := session.Program()
  graph := NewTransformGraph(program, root)
  if before := text(program); !strings.Contains(before, "one = 1") || projected != 3 {
    t.Fatalf("the load projected %d files and prints %q", projected, before)
  }

  const moved = "import { two } from \"./two\";\nexport const one = two;\n"
  write("src/one.ts", moved)
  second := document("second")
  projected = 0
  files, _, loads, reads, ok := session.AdvanceContent([]string{one}, second)
  if !ok || len(files) != 1 || loads != 1 || reads != 1 {
    t.Fatalf("the edit moved %v with %d loads and %d reads, accepted %t", files, loads, reads, ok)
  }
  if diagnostics := program.Diagnostics(); len(diagnostics) != 0 {
    t.Fatalf("the edited project: %v", diagnostics)
  }
  updated, _ := UpdateTransformGraph(program, root, map[string]struct{}{"src/one.ts": {}}, graph)
  if after := text(program); after != moved || projected != 1 {
    t.Errorf("the edit projected %d files and prints %q", projected, after)
  }
  if updated.CompilationSnapshot != "second" {
    t.Errorf("the updated graph names the document %q", updated.CompilationSnapshot)
  }
  if snapshot := program.compilationSnapshot; snapshot == nil || !reflect.DeepEqual(snapshot.invocation, compilationSnapshotData{}) {
    t.Errorf("the session still holds the answers of the document it followed: %+v", snapshot)
  }

  cold := NewTransformGraph(open("cold", nil).Program(), root)
  kept := NewTransformGraph(open("kept", program).Program(), root)
  for _, resident := range []struct {
    name string
    *TransformGraph
  }{{"updated", updated}, {"kept", kept}} {
    for _, section := range []struct {
      name      string
      got, want any
    }{
      {"edges", resident.Edges, cold.Edges},
      {"configs", resident.Configs, cold.Configs},
      {"candidates", resident.Candidates, cold.Candidates},
      {"resolution inputs", resident.ResolutionInputs, cold.ResolutionInputs},
      {"proof failures", resident.InputProofFailures, cold.InputProofFailures},
      {"hashes", resident.InputHashes, cold.InputHashes},
      {"realpaths", resident.InputRealpaths, cold.InputRealpaths},
      {"observations", resident.InputObservations, cold.InputObservations},
    } {
      if !reflect.DeepEqual(section.got, section.want) {
        t.Errorf("%s of the %s graph are %+v, of a cold one %+v", section.name, resident.name, section.got, section.want)
      }
    }
  }
}
