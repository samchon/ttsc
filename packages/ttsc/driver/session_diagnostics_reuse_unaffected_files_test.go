package driver

import (
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"
)

// TestSessionDiagnosticsReuseUnaffectedFiles verifies a resident Session
// re-checks only the files an edit affects and reports exactly what a cold
// load reports (#2011).
//
// Before #2011 every generation recomputed every file's semantic diagnostics
// on a new checker. Upstream reuses a diagnostic as the identical object, so
// pointer identity proves reuse and a fresh object proves a re-check.
//
//  1. Load a Session with IncrementalDiagnostics over two independent
//     erroneous files and an importer whose error depends on a provider.
//  2. Edit one independent file: only its diagnostic is a new object, and the
//     report equals a cold load's.
//  3. Retype the provider: the importer's error disappears, the unrelated file
//     keeps its object, and the report equals a cold load's.
//  4. Without the option, the same edit re-checks every file.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply generations answer Program.Diagnostics, whose retained raw diagnostics expose reuse, and every report is compared with a cold LoadProgram.
// @evidence contracts/testing.md#independent-expectations Affected files follow from the authored import graph; cold loads of the same files supply the expected diagnostics.
// @evidence contracts/testing.md#distinguishing-cases An independent edit keeps other objects; an exported type change re-checks its importer and drops its error; the option-free Session re-checks the unrelated file, so a lost gate or a stale importer fails a distinct assertion.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project with in-process Sessions that the test closes; no native binary starts.
func TestSessionDiagnosticsReuseUnaffectedFiles(t *testing.T) {
  t.Parallel()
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
  write("tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
  write("src/alpha.ts", "export const alpha: number = \"alpha\";\n")
  beta := write("src/beta.ts", "export const beta: number = \"beta\";\n")
  provider := write("src/provider.ts", "export const value: number = 1;\n")
  write("src/importer.ts", "import { value } from \"./provider\";\nexport const text: string = value;\n")

  rawByFile := func(diagnostics []Diagnostic) map[string]*ast.Diagnostic {
    out := map[string]*ast.Diagnostic{}
    for _, diagnostic := range diagnostics {
      if diagnostic.raw != nil && diagnostic.File != "" {
        out[filepath.Base(diagnostic.File)] = diagnostic.raw
      }
    }
    return out
  }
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
      if want.File != got.File || want.Line != got.Line || want.Column != got.Column || want.Code != got.Code || want.Message != got.Message {
        t.Fatalf("%s: diagnostic %d = %+v, cold %+v", label, index, got, want)
      }
    }
  }
  open := func(incremental bool) *Session {
    t.Helper()
    session, diags, err := NewSession(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true, IncrementalDiagnostics: incremental})
    if err != nil || session == nil {
      t.Fatalf("NewSession: %v %v", err, diags)
    }
    t.Cleanup(func() { _ = session.Close() })
    return session
  }

  session := open(true)
  initial := session.Program().Diagnostics()
  matchesCold("initial", initial)
  first := rawByFile(initial)
  for _, name := range []string{"alpha.ts", "beta.ts", "importer.ts"} {
    if first[name] == nil {
      t.Fatalf("initial report lacks %s: %v", name, initial)
    }
  }

  betaText := "export const beta: boolean = 1;\n"
  write("src/beta.ts", betaText)
  if !session.Apply(beta, betaText) {
    t.Fatal("body edit should update the resident Program")
  }
  edited := session.Program().Diagnostics()
  matchesCold("independent edit", edited)
  second := rawByFile(edited)
  if second["alpha.ts"] != first["alpha.ts"] || second["importer.ts"] != first["importer.ts"] {
    t.Fatal("independent edit re-checked an unaffected file")
  }
  if second["beta.ts"] == first["beta.ts"] {
    t.Fatal("edited beta.ts kept its stale diagnostic")
  }

  providerText := "export const value: string = \"value\";\n"
  write("src/provider.ts", providerText)
  session.Apply(provider, providerText)
  retyped := session.Program().Diagnostics()
  matchesCold("exported type change", retyped)
  third := rawByFile(retyped)
  if third["importer.ts"] != nil {
    t.Fatal("importer.ts kept a stale error after its provider changed")
  }
  if third["alpha.ts"] != first["alpha.ts"] {
    t.Fatal("exported type change re-checked unrelated alpha.ts")
  }

  plain := open(false)
  before := rawByFile(plain.Program().Diagnostics())
  write("src/beta.ts", "export const beta: boolean = 2;\n")
  plain.Apply(beta, "export const beta: boolean = 2;\n")
  after := rawByFile(plain.Program().Diagnostics())
  if after["alpha.ts"] == nil || after["alpha.ts"] == before["alpha.ts"] {
    t.Fatal("a Session without IncrementalDiagnostics should re-check every file")
  }
}
