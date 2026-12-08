package driver

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
)

func residentFixtureWriter(t *testing.T, root string) func(name, text string) string {
  return func(name, text string) string {
    t.Helper()
    file := filepath.Join(root, name)
    if err := os.MkdirAll(filepath.Dir(file), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return file
  }
}

func newIncrementalSession(t *testing.T, root string) *Session {
  t.Helper()
  session, diags, err := NewSession(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true, IncrementalDiagnostics: true})
  if err != nil || session == nil {
    t.Fatalf("NewSession: %v %v", err, diags)
  }
  return session
}

func containsCode(diagnostics []Diagnostic, code int32) bool {
  for _, diagnostic := range diagnostics {
    if diagnostic.Code == code {
      return true
    }
  }
  return false
}

// assertMatchesCold requires resident, program's report for this
// generation, to equal a cold load's, including each raw diagnostic's related
// locations, and requires every location to name program's current
// SourceFile.
func assertMatchesCold(t *testing.T, root, label string, program *Program, resident []Diagnostic) {
  t.Helper()
  cold, _, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true})
  if err != nil || cold == nil {
    t.Fatalf("%s: cold load: %v", label, err)
  }
  defer cold.Close()
  expected := cold.Diagnostics()
  if len(expected) != len(resident) {
    t.Fatalf("%s: resident %d diagnostics, cold %d\nresident=%v\ncold=%v", label, len(resident), len(expected), resident, expected)
  }
  for index := range expected {
    want, got := expected[index], resident[index]
    if want.File != got.File || want.Line != got.Line || want.Column != got.Column || want.Code != got.Code || want.Message != got.Message {
      t.Fatalf("%s: diagnostic %d = %+v, cold %+v", label, index, got, want)
    }
    if (want.raw == nil) != (got.raw == nil) {
      t.Fatalf("%s: diagnostic %d raw presence differs", label, index)
    }
    if want.raw != nil {
      assertRelatedMatches(t, label, program, want.raw.RelatedInformation(), got.raw.RelatedInformation())
    }
  }
}

func assertRelatedMatches(t *testing.T, label string, program *Program, want, got []*ast.Diagnostic) {
  t.Helper()
  if len(want) != len(got) {
    t.Fatalf("%s: %d related locations, cold %d", label, len(got), len(want))
  }
  for index := range want {
    if want[index].Pos() != got[index].Pos() || want[index].Len() != got[index].Len() {
      t.Fatalf("%s: related location %d at %d+%d, cold %d+%d", label, index, got[index].Pos(), got[index].Len(), want[index].Pos(), want[index].Len())
    }
    if file := got[index].File(); file != nil && program.TSProgram.GetSourceFile(file.FileName()) != file {
      t.Fatalf("%s: related location %d names a previous generation's %s", label, index, file.FileName())
    }
    assertRelatedMatches(t, label, program, want[index].RelatedInformation(), got[index].RelatedInformation())
  }
}
