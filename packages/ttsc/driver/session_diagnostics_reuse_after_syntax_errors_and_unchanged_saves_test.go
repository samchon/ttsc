package driver

import (
  "path/filepath"
  "testing"
)

// TestSessionDiagnosticsReuseAfterSyntaxErrorsAndUnchangedSaves verifies a
// resident Session reuses diagnostics only from an answer that reached the
// semantic stage, and still reuses them across a save that left a file's
// text unchanged (#2011).
//
// An answer that stopped at a syntax error cached no semantic diagnostics, so
// reading them to decide reuse checked the whole previous Program, and on
// TypeScript-Go 7.0 that check found a deferred global diagnostic too late, so
// the next answer lost it. A save with unchanged text re-parses the file; its
// own kept diagnostic would name the previous SourceFile, but the diagnostics
// of other files stay valid.
//
//  1. Check a project whose `beta.ts` has a syntax error beside a `using`
//     declaration that needs a missing global type, then fix `beta.ts`: the
//     resident report equals a cold load's, including the global diagnostic.
//  2. Save `beta.ts`, which has no diagnostic, with its text unchanged: the
//     error of `gamma.ts` stays the same object.
//  3. Save `gamma.ts` with its text unchanged: its error names the current
//     SourceFile and the report equals a cold load's.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply generations answer Program.Diagnostics, compared with cold LoadProgram output, with the current SourceFiles and with the previous answer's raw diagnostic objects.
// @evidence contracts/testing.md#independent-expectations TS1109, TS2318 and TS2322 follow from the authored sources and lib; cold loads are the oracle, and object identity follows from whether a file was re-parsed.
// @evidence contracts/testing.md#distinguishing-cases A syntax-error answer followed by its fix fails if reuse reads an answer that never reached the semantic stage; an unchanged save of a diagnostic-free file fails if any re-parse refuses reuse; an unchanged save of the erroneous file fails if its kept diagnostic names the old SourceFile.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over temporary projects with in-process Sessions that the test closes; no native binary starts.
func TestSessionDiagnosticsReuseAfterSyntaxErrorsAndUnchangedSaves(t *testing.T) {
  t.Run("after a syntax error", func(t *testing.T) {
    root := t.TempDir()
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[],"lib":["es2022"],"target":"es2022"},"include":["src"]}`)
    write("src/alpha.ts", "declare const resource: { [Symbol.dispose](): void };\nexport function run(): void {\n  using held = resource;\n}\n")
    beta := write("src/beta.ts", "export const beta: number = ;\n")
    session := newIncrementalSession(t, root)
    defer session.Close()
    report := session.Program().Diagnostics()
    if !containsCode(report, 1109) {
      t.Fatalf("fixture should report a syntax error: %v", report)
    }
    assertMatchesCold(t, root, "syntax error", session.Program(), report)

    fixed := "export const beta: number = 1;\n"
    write("src/beta.ts", fixed)
    session.Apply(beta, fixed)
    report = session.Program().Diagnostics()
    if !containsCode(report, 2318) {
      t.Fatalf("the fixed project must report the missing global type: %v", report)
    }
    assertMatchesCold(t, root, "syntax error fixed", session.Program(), report)
  })

  t.Run("unchanged saves", func(t *testing.T) {
    root := t.TempDir()
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
    betaText := "export const beta: number = 1;\n"
    gammaText := "export const gamma: number = \"gamma\";\n"
    beta := write("src/beta.ts", betaText)
    gamma := write("src/gamma.ts", gammaText)
    session := newIncrementalSession(t, root)
    defer session.Close()
    gammaError := func(report []Diagnostic) *Diagnostic {
      t.Helper()
      for _, diagnostic := range report {
        if diagnostic.Code == 2322 && filepath.Base(diagnostic.File) == "gamma.ts" {
          return &diagnostic
        }
      }
      t.Fatalf("gamma.ts must report its error: %v", report)
      return nil
    }
    before := gammaError(session.Program().Diagnostics()).raw

    session.Apply(beta, betaText)
    report := session.Program().Diagnostics()
    if after := gammaError(report).raw; after != before {
      t.Fatal("an unchanged save of a file without diagnostics re-checked gamma.ts")
    }
    assertMatchesCold(t, root, "unchanged save of beta.ts", session.Program(), report)

    session.Apply(gamma, gammaText)
    report = session.Program().Diagnostics()
    current := gammaError(report).raw
    if file := current.File(); session.Program().TSProgram.GetSourceFile(file.FileName()) != file {
      t.Fatalf("gamma.ts's error names a previous generation's %s", file.FileName())
    }
    assertMatchesCold(t, root, "unchanged save of gamma.ts", session.Program(), report)
  })
}
