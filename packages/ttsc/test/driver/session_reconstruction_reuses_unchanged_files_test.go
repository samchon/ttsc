package driver_test

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverSessionReconstructionReusesUnchangedFiles verifies an edit that
// moves imports reconstructs the resident Program from the files it already
// parsed rather than parsing every file again.
//
// TypeScript-Go's UpdateProgram replaces one file in place only while its
// imports stay put; otherwise it builds a whole new Program. Built over a plain
// host, that Program parsed every file once more, so each import edit in a
// watch cost a cold load, and the new ASTs withdrew every file's diagnostic
// reuse. tsc's watch builds its next Program from the files it parsed.
//
//  1. Open a resident Session on three listed files, one with a type error, and
//     a fourth file on disk that nothing imports yet.
//  2. Apply an edit that imports the fourth file and misuses its export.
//  3. Assert the update reconstructed the Program, the unchanged files are the
//     same parsed files, the edited and newly imported files are new, and the
//     diagnostics are those a cold load of the same text reports.
//
// @evidence contracts/testing.md#behavioral-verification The real Session's Apply result, the current generation's SourceFile pointers and its diagnostics are the observed behavior, compared against a cold NewSession over the edited text.
// @evidence contracts/testing.md#independent-expectations Adding an import cannot be replaced in place, so the update reconstructs; the unchanged files' text is unchanged, so they are the parsed files; the two errors follow from the authored assignments.
// @evidence contracts/testing.md#distinguishing-cases An unchanged file kept versus re-parsed separates reuse from a cold reconstruction; the edited file and the newly imported one must still be fresh; the pre-existing error in an unchanged file must survive.
// @evidence contracts/testing.md#execution-ownership Go test/driver owns its temporary project and closes both sessions.
func TestDriverSessionReconstructionReusesUnchangedFiles(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"noEmit":true},"files":["a.ts","b.ts","c.ts"]}`)
  writeProjectFile(t, root, "a.ts", "import { b } from \"./b\";\nexport const a: number = b;\n")
  writeProjectFile(t, root, "b.ts", "export const b: number = 1;\n")
  writeProjectFile(t, root, "c.ts", "export const c: boolean = 1;\n")
  writeProjectFile(t, root, "d.ts", "export const d: string = 'd';\n")
  a := filepath.Join(root, "a.ts")
  b := filepath.Join(root, "b.ts")
  c := filepath.Join(root, "c.ts")
  d := filepath.Join(root, "d.ts")

  session, diags, err := driver.NewSession(root, "tsconfig.json", driver.LoadProgramOptions{ForceNoEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if session == nil {
    t.Fatalf("NewSession returned nil (diagnostics: %v)", diags)
  }
  defer session.Close()
  before := session.Program()
  oldA, oldB, oldC := before.SourceFile(a), before.SourceFile(b), before.SourceFile(c)
  if oldA == nil || oldB == nil || oldC == nil {
    t.Fatal("the listed files must load")
  }
  if before.SourceFile(d) != nil {
    t.Fatal("nothing imports d.ts yet")
  }

  edited := "import { b } from \"./b\";\nimport { d } from \"./d\";\nexport const a: number = b + d;\n"
  if reused := session.Apply(a, edited); reused {
    t.Fatal("a moved import cannot replace the file in place")
  }
  after := session.Program()
  if after.SourceFile(b) != oldB || after.SourceFile(c) != oldC {
    t.Fatal("the reconstruction parsed an unchanged file again")
  }
  if file := after.SourceFile(a); file == nil || file == oldA || file.Text() != edited {
    t.Fatal("the edited file must be its new text")
  }
  if after.SourceFile(d) == nil {
    t.Fatal("the newly imported file must load")
  }
  current := after.Diagnostics()
  for _, text := range []string{
    "Type 'string' is not assignable to type 'number'",
    "Type 'number' is not assignable to type 'boolean'",
  } {
    if !hasDiagnosticText(current, text) {
      t.Fatalf("missing %q: %v", text, current)
    }
  }

  writeProjectFile(t, root, "a.ts", edited)
  cold, coldDiags, err := driver.NewSession(root, "tsconfig.json", driver.LoadProgramOptions{ForceNoEmit: true})
  if err != nil {
    t.Fatal(err)
  }
  if cold == nil {
    t.Fatalf("cold NewSession returned nil (diagnostics: %v)", coldDiags)
  }
  defer cold.Close()
  if got, want := diagnosticKeys(current), diagnosticKeys(cold.Program().Diagnostics()); !equalKeys(got, want) {
    t.Fatalf("diagnostics differ from a cold load:\n got %v\nwant %v", got, want)
  }
}

func diagnosticKeys(diags []driver.Diagnostic) []string {
  keys := make([]string, 0, len(diags))
  for _, diag := range diags {
    keys = append(keys, filepath.Base(diag.File)+": "+diag.Message)
  }
  return keys
}

func equalKeys(left, right []string) bool {
  if len(left) != len(right) {
    return false
  }
  counts := map[string]int{}
  for _, key := range left {
    counts[key]++
  }
  for _, key := range right {
    counts[key]--
    if counts[key] < 0 {
      return false
    }
  }
  return true
}
