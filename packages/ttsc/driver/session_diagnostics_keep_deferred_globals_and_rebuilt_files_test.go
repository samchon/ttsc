package driver

import (
  "os"
  "path/filepath"
  "testing"
)

// TestSessionDiagnosticsKeepDeferredGlobalsAndRebuiltFiles verifies the two
// generations where reusing semantic diagnostics could diverge from a cold
// check (#2011).
//
// A missing global type is reported only by the checker that looked it up, so
// an unchanged file that triggered it is not re-checked in the next
// generation. A rebuilt Program re-parses every file, so a reused diagnostic
// would still point at the previous generation's SourceFile.
//
//  1. Under a lib without Disposable, a `using` declaration reports TS2318;
//     an edit to another file must still report it, equal to a cold load.
//  2. Remove the `using` declaration, so no global diagnostic refuses reuse,
//     then add an import to another file, which rebuilds the Program: every
//     reported diagnostic must point at the current generation's SourceFile
//     and equal a cold load.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply generations answer Program.Diagnostics, compared with cold LoadProgram output and with the current Program's SourceFile identities.
// @evidence contracts/testing.md#independent-expectations TS2318 follows from the authored lib selection; the cold load is the oracle for both generations; the current SourceFile is the Program's own lookup.
// @evidence contracts/testing.md#distinguishing-cases A body edit that reuses the Program and an import edit that rebuilds it are separate generations; on TypeScript-Go 7.0 losing the deferred global fails the first (7.1 reports it either way); with the global removed first, only the re-parse refusal keeps a stale SourceFile from the second.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project with an in-process Session the test closes; no native binary starts.
func TestSessionDiagnosticsKeepDeferredGlobalsAndRebuiltFiles(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) string {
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
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es2022"],"target":"es2022"},"include":["src"]}`)
  write("src/alpha.ts", "declare const resource: { [Symbol.dispose](): void };\nexport function run(): void {\n  using held = resource;\n}\n")
  beta := write("src/beta.ts", "export const beta: number = 1;\n")
  write("src/gamma.ts", "export const gamma: number = \"gamma\";\n")

  matchesCold := func(label string, resident []Diagnostic) {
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
      if want.File != got.File || want.Line != got.Line || want.Code != got.Code || want.Message != got.Message {
        t.Fatalf("%s: diagnostic %d = %+v, cold %+v", label, index, got, want)
      }
    }
  }
  hasCode := func(diagnostics []Diagnostic, code int32) bool {
    for _, diagnostic := range diagnostics {
      if diagnostic.Code == code {
        return true
      }
    }
    return false
  }

  session, diags, err := NewSession(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true, IncrementalDiagnostics: true})
  if err != nil || session == nil {
    t.Fatalf("NewSession: %v %v", err, diags)
  }
  defer session.Close()
  initial := session.Program().Diagnostics()
  if !hasCode(initial, 2318) {
    t.Fatalf("fixture should report a missing global type: %v", initial)
  }
  matchesCold("initial", initial)

  betaText := "export const beta: number = 2;\n"
  write("src/beta.ts", betaText)
  if !session.Apply(beta, betaText) {
    t.Fatal("body edit should update the resident Program")
  }
  matchesCold("body edit beside a deferred global", session.Program().Diagnostics())

  // Drop the deferred global first, so only the re-parse refusal stands
  // between the rebuilt Program and a stale reused diagnostic.
  alphaText := "export function run(): void {}\n"
  write("src/alpha.ts", alphaText)
  session.Apply(filepath.Join(root, "src", "alpha.ts"), alphaText)
  matchesCold("deferred global removed", session.Program().Diagnostics())

  importText := "import { gamma } from \"./gamma\";\nexport const beta: number = gamma;\n"
  write("src/beta.ts", importText)
  session.Apply(beta, importText)
  rebuilt := session.Program()
  current := rebuilt.Diagnostics()
  matchesCold("rebuilt Program", current)
  for _, diagnostic := range current {
    if diagnostic.raw == nil || diagnostic.raw.File() == nil {
      continue
    }
    file := diagnostic.raw.File()
    if rebuilt.TSProgram.GetSourceFile(file.FileName()) != file {
      t.Fatalf("diagnostic %q points at a previous generation's %s", diagnostic.Message, file.FileName())
    }
  }
}
