package driver

import "testing"

// TestSessionDiagnosticsFollowADeclarationThatMoved verifies a resident
// Session's report locates a declaration where its file now places it, after
// an edit that moves the declaration without changing its signature.
//
// The consumer's diagnostic has a related location in the declaring file.
// Lines added above the declaration change the file's text but not its
// declaration signature, so upstream proves the consumer unaffected and reuses
// its diagnostic, whose related location names the declaring file as it was
// parsed before the lines were added, at the old position.
//
//  1. Load a Session over a declaration in provider.ts and its consumer, then
//     edit the declaration so the consumer fails with a related location in
//     provider.ts.
//  2. Add lines above the declaration.
//  3. Require the report to equal a cold load's, with every related location at
//     the moved position in the current provider.ts.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply generations answer Program.Diagnostics, compared with a cold LoadProgram, raw related locations included, and with the current Program's SourceFile identities.
// @evidence contracts/testing.md#independent-expectations The cold load of the moved declaration is the oracle, and the current SourceFile is the Program's own lookup by path.
// @evidence contracts/testing.md#distinguishing-cases The added lines keep the declaration signature, so upstream reuses the consumer's diagnostic; only a related location at the moved position in the current SourceFile matches the cold load.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project with an in-process Session the test closes; no native binary starts.
func TestSessionDiagnosticsFollowADeclarationThatMoved(t *testing.T) {
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
  write("src/provider.ts", "export interface Foo {\n  a: string;\n}\n")
  write("src/consumer.ts", "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: \"a\" };\n")
  session := newIncrementalSession(t, root)
  defer session.Close()
  assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())

  // A loaded generation records each file's text hash as its signature; an
  // edit that is checked records the declaration signature the move below
  // keeps.
  declared := "export interface Foo {\n  a: number;\n}\n"
  session.Apply(write("src/provider.ts", declared), declared)
  checked := session.Program().Diagnostics()
  if !containsCode(checked, 2322) {
    t.Fatalf("the consumer must fail against the declaration: %v", checked)
  }
  assertMatchesCold(t, root, "declaration", session.Program(), checked)

  moved := "\n\n\n" + declared
  session.Apply(write("src/provider.ts", moved), moved)
  if !session.Program().IncrementalDiagnostics() {
    t.Fatal("the moved generation left the incremental diagnostic path")
  }
  report := session.Program().Diagnostics()
  if !containsCode(report, 2322) {
    t.Fatalf("the moved declaration must still fail the consumer: %v", report)
  }
  assertMatchesCold(t, root, "moved declaration", session.Program(), report)
}
