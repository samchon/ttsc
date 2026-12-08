package driver

import (
  "testing"
)

// TestSessionDiagnosticsNameCurrentFilesAfterARebuild verifies a resident
// Session's report names the current generation's SourceFiles after an edit
// that rebuilds the Program, and equals a cold load's (#2011).
//
// `tsc --watch` keeps unchanged SourceFiles through its parse cache, so a
// reused diagnostic names a file the new Program holds. ttsc's hosts rebuild
// without one and re-parse every file; a reused diagnostic would name the
// previous generation's SourceFile, which split lint's per-file summary.
//
//  1. Load a Session with IncrementalDiagnostics over a file with an error and
//     an unrelated file.
//  2. Add an import to the unrelated file, which rebuilds the Program: every
//     diagnostic names the current generation's SourceFile, and the report
//     equals a cold load's.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply generations answer Program.Diagnostics, compared with a cold LoadProgram and with the current Program's SourceFile identities.
// @evidence contracts/testing.md#independent-expectations The import edit changes the import list, which upstream answers with a rebuild; the current SourceFile is the Program's own lookup, and the cold load is the oracle.
// @evidence contracts/testing.md#distinguishing-cases A rebuild re-parses the erroneous file with unchanged text, so reusing its diagnostic names the previous SourceFile and fails the identity check.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project with an in-process Session the test closes; no native binary starts.
func TestSessionDiagnosticsNameCurrentFilesAfterARebuild(t *testing.T) {
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
  write("src/gamma.ts", "export const gamma: number = \"gamma\";\n")
  beta := write("src/beta.ts", "export const beta: number = 1;\n")
  session := newIncrementalSession(t, root)
  defer session.Close()
  assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())

  importText := "import { gamma } from \"./gamma\";\nexport const beta: number = gamma;\n"
  write("src/beta.ts", importText)
  session.Apply(beta, importText)
  rebuilt := session.Program()
  current := rebuilt.Diagnostics()
  if !containsCode(current, 2322) {
    t.Fatalf("the rebuilt generation must keep gamma.ts's error: %v", current)
  }
  for _, diagnostic := range current {
    if diagnostic.raw == nil || diagnostic.raw.File() == nil {
      continue
    }
    file := diagnostic.raw.File()
    if rebuilt.TSProgram.GetSourceFile(file.FileName()) != file {
      t.Fatalf("diagnostic %q names a previous generation's %s", diagnostic.Message, file.FileName())
    }
  }
  assertMatchesCold(t, root, "rebuilt Program", rebuilt, current)
}
