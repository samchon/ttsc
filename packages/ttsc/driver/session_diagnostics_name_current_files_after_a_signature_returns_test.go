package driver

import "testing"

// TestSessionDiagnosticsNameCurrentFilesAfterASignatureReturns verifies a
// resident Session's reused diagnostics never name a SourceFile the current
// generation does not hold, when a declaration leaves and returns to the same
// signature while its consumer stays unchecked.
//
// Upstream copies an unaffected file's semantic diagnostics with their related
// locations on the SourceFile they were computed against. A syntax error in
// the declaring file stops the diagnostic query before the semantic stage, so
// its consumer is not checked while the declaration is broken. When the
// declaration returns to its last checked signature, upstream proves the
// consumer unaffected and reuses its diagnostic, whose related location names
// the declaring file as it was parsed before the syntax error.
//
//  1. Load a Session over a declaration in provider.ts and its consumer, then
//     edit the declaration so the consumer fails with a related location in
//     provider.ts.
//  2. Break provider.ts with a syntax error, then restore the failing text.
//  3. Require the report to equal a cold load's, with every related location
//     naming the current provider.ts.
//
// @evidence contracts/testing.md#behavioral-verification Real Session.Apply generations answer Program.Diagnostics, compared with a cold LoadProgram, raw related locations included, and with the current Program's SourceFile identities.
// @evidence contracts/testing.md#independent-expectations The cold load of the restored files is the oracle, and the current SourceFile is the Program's own lookup by path.
// @evidence contracts/testing.md#distinguishing-cases The restored provider.ts is a new SourceFile with the text the reused diagnostic was computed against, so only an identity check separates a stale related location from a current one; the syntax error keeps the consumer unchecked in between.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project with an in-process Session the test closes; no native binary starts.
func TestSessionDiagnosticsNameCurrentFilesAfterASignatureReturns(t *testing.T) {
  root := t.TempDir()
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"types":[]},"include":["src"]}`)
  original := "export interface Foo {\n  a: string;\n}\n"
  write("src/provider.ts", original)
  write("src/consumer.ts", "import type { Foo } from \"./provider\";\nexport const f: Foo = { a: \"a\" };\n")
  session := newIncrementalSession(t, root)
  defer session.Close()
  assertMatchesCold(t, root, "initial", session.Program(), session.Program().Diagnostics())

  // A loaded generation records each file's text hash as its signature; an
  // edit that is checked records the declaration signature the return below
  // is compared with.
  declared := "export interface Foo {\n  a: number;\n}\n"
  session.Apply(write("src/provider.ts", declared), declared)
  checked := session.Program().Diagnostics()
  if !containsCode(checked, 2322) {
    t.Fatalf("the consumer must fail against the declaration: %v", checked)
  }
  assertMatchesCold(t, root, "declaration", session.Program(), checked)

  broken := "export interface Foo {\n  a: string\n"
  session.Apply(write("src/provider.ts", broken), broken)
  assertMatchesCold(t, root, "broken declaration", session.Program(), session.Program().Diagnostics())

  session.Apply(write("src/provider.ts", declared), declared)
  if !session.Program().IncrementalDiagnostics() {
    t.Fatal("the restored generation left the incremental diagnostic path")
  }
  restored := session.Program().Diagnostics()
  if !containsCode(restored, 2322) {
    t.Fatalf("the restored declaration must fail the consumer again: %v", restored)
  }
  assertMatchesCold(t, root, "restored declaration", session.Program(), restored)
}
