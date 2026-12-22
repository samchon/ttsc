package driver

import (
  "fmt"
  "testing"
)

// TestProgramDiagnosticsRepeatAGenerationsAnswer verifies Program.Diagnostics
// answers a generation asked again exactly as it first answered, when the
// project has a global diagnostic (#2011).
//
// Upstream skips the semantic stage when asked again after its checking found
// a global diagnostic such as a missing global type, so a second request for
// the same Program kept that one error and dropped every other. Resident hosts
// ask again on a cycle without source changes.
//
//  1. Load a project whose `using` declaration needs a type the selected lib
//     lacks, beside an ordinary type error, with and without
//     IncrementalDiagnostics.
//  2. Ask Diagnostics again several times: every answer equals the first, which
//     reports both errors.
//
// @evidence contracts/testing.md#behavioral-verification Real Session Programs, with and without IncrementalDiagnostics, answer Diagnostics repeatedly; their reports are compared.
// @evidence contracts/testing.md#independent-expectations TS2318 follows from the selected lib and TS2322 from the authored assignment; the first answer is upstream's own first-pass report.
// @evidence contracts/testing.md#distinguishing-cases Both the plain and the incremental diagnostic paths are asked again; an answer missing TS2322 or differing from the first fails.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project with in-process Programs the test closes; no native binary starts.
func TestProgramDiagnosticsRepeatAGenerationsAnswer(t *testing.T) {
  for _, incremental := range []bool{false, true} {
    t.Run(fmt.Sprintf("incremental %v", incremental), func(t *testing.T) {
      root := t.TempDir()
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es2022"],"skipDefaultLibCheck":true,"target":"es2022"},"include":["src"]}`)
      write("src/alpha.ts", "declare const resource: { [Symbol.dispose](): void };\nexport function run(): void {\n  using held = resource;\n}\n")
      write("src/beta.ts", "export const beta: number = \"beta\";\n")
      session, diags, err := NewSession(root, "tsconfig.json", LoadProgramOptions{ForceNoEmit: true, IncrementalDiagnostics: incremental})
      if err != nil || session == nil {
        t.Fatalf("NewSession: %v %v", err, diags)
      }
      defer session.Close()
      first := fmt.Sprint(session.Program().Diagnostics())
      if !containsCode(session.Program().Diagnostics(), 2318) || !containsCode(session.Program().Diagnostics(), 2322) {
        t.Fatalf("the fixture must report the global and the ordinary error: %s", first)
      }
      for index := 0; index < 3; index++ {
        if again := fmt.Sprint(session.Program().Diagnostics()); again != first {
          t.Fatalf("answer %d differs from the first\nfirst=%s\nagain=%s", index, first, again)
        }
      }
    })
  }
}
