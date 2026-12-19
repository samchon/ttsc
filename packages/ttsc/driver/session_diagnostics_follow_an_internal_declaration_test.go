package driver

import "testing"

// TestSessionDiagnosticsFollowAnInternalDeclaration verifies a resident
// Session matches a cold load after an @internal declaration changes under
// stripInternal.
//
// On TypeScript 7.0 a change to a global declaration's type made the resident
// report differ from a cold load: the compiler computed the affected files and
// then discarded them. This generation keeps the cold load's answer, including
// when the changed declaration is @internal.
//
//  1. Load a public export, an @internal export, an importer and an unrelated
//     file, with stripInternal on.
//  2. Change the internal declaration's type.
//  3. Require the cold load's report, and that the unrelated file was not part
//     of a whole-program check.
//
// @evidence contracts/testing.md#behavioral-verification A real Session answers and is compared with a cold load.
// @evidence contracts/testing.md#independent-expectations The cold load is the oracle. The checked-file count is read from the Session.
// @evidence contracts/testing.md#distinguishing-cases The internal type changes while the public export and the unrelated file do not.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project; the Session is closed.
func TestSessionDiagnosticsFollowAnInternalDeclaration(t *testing.T) {
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"stripInternal":true,"types":[]},"include":["src"]}`)
  write("src/value.ts", "export const value = 1;\n/** @internal */\nexport const hidden: number = 1;\n")
  write("src/reader.ts", "import { value } from \"./value\";\nexport const read: number = value;\n")
  write("src/other.ts", "export const other = 1;\n")
  session := newIncrementalSession(t, root)
  defer session.Close()
  assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())
  text := "export const value = 1;\n/** @internal */\nexport const hidden: string = \"1\";\n"
  session.Apply(write("src/value.ts", text), text)
  assertMatchesCold(t, root, "internal type", session.Program(), session.Program().Diagnostics())
  files := len(session.Program().TSProgram.SourceFiles())
  if checked := session.Program().CheckedFiles(); checked == 0 || checked >= files {
    t.Fatalf("checked %d of %d files", checked, files)
  }
}
