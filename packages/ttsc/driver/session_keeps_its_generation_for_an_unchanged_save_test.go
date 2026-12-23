package driver

import (
  "path/filepath"
  "testing"
)

// TestSessionKeepsItsGenerationForAnUnchangedSave verifies Session.Apply with
// the text a file already has keeps the resident generation, so diagnostic
// reuse survives a save that changed nothing (#2011).
//
// An unchanged save re-parsed the file into a new generation, and since a
// re-parsed unchanged file withdraws reuse, a format-on-save that moved
// nothing re-checked every file.
//
//  1. Load a Session with IncrementalDiagnostics over a file with an error.
//  2. Apply the same text to that file and to a file without diagnostics, also
//     behind a byte order mark: the Program and the error's diagnostic object
//     are the ones before.
//  3. Apply an edit to the clean file: the error's diagnostic object is still
//     reused, and the report equals a cold load's. Ask which text the Session
//     holds before and after: the one it was last given.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply calls are observed through the resident Program pointer and the raw diagnostic objects Program.Diagnostics returns.
// @evidence contracts/testing.md#independent-expectations An unchanged save changes no input, so the same generation is expected; the cold load is the oracle after a real edit.
// @evidence contracts/testing.md#distinguishing-cases An unchanged save of the erroneous file, of a clean file and of that file's text behind a byte order mark are separate steps, and a later real edit shows reuse still holds; a new generation or a re-check fails the identity assertions.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over an in-memory project with an in-process Session the test closes; no native binary starts.
func TestSessionKeepsItsGenerationForAnUnchangedSave(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", memoryConfig)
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
  generation := session.Program().TSProgram

  // A buffer read from disk can keep a byte order mark the parsed text lacks.
  saves := []struct{ file, text string }{{gamma, gammaText}, {beta, betaText}, {beta, sourcePreambleBOM + betaText}}
  for _, save := range saves {
    session.Apply(save.file, save.text)
    if session.Program().TSProgram != generation {
      t.Fatalf("an unchanged save of %s made a new generation", filepath.Base(save.file))
    }
    if gammaError(session.Program().Diagnostics()).raw != before {
      t.Fatalf("an unchanged save of %s re-checked gamma.ts", filepath.Base(save.file))
    }
  }

  edited := "export const beta: number = 2;\n"
  write("src/beta.ts", edited)
  for _, held := range []struct {
    file, text   string
    member, same bool
  }{{beta, betaText, true, true}, {beta, sourcePreambleBOM + betaText, true, true}, {beta, edited, true, false}, {root + "/src/absent.ts", "", false, false}} {
    if member, same := session.Holds(held.file, held.text); member != held.member || same != held.same {
      t.Errorf("%s holds %q: %t %t, want %t %t", filepath.Base(held.file), held.text, member, same, held.member, held.same)
    }
  }
  session.Apply(beta, edited)
  if _, same := session.Holds(beta, edited); !same {
    t.Error("an applied edit is not the held text")
  }
  report := session.Program().Diagnostics()
  if gammaError(report).raw != before {
    t.Fatal("an edit of beta.ts re-checked gamma.ts")
  }
  assertMatchesCold(t, root, "edit after unchanged saves", session.Program(), report)
}
