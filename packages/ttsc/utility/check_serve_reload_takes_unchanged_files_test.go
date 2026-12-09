package utility

import (
  "path/filepath"
  "runtime"
  "strings"
  "testing"
  "weak"

  "github.com/microsoft/typescript-go/shim/ast"
)

// TestCheckServeReloadTakesUnchangedFiles verifies a resident check that must
// load its Program again builds it from the files it already parsed, and
// still answers what a cold check answers.
//
// A file added or removed reaches the resident check as an invalidation, which
// closed the Program and parsed every file again. tsc's watch builds the next
// Program from the files it parsed, so only the new and the edited files are
// parsed. A file reused this way must still read the same text: one that
// changed on disk without being named is parsed again.
//
//  1. Load a project of two sources, one failing.
//  2. Add a source and invalidate: require a reload that kept both sources'
//     parsed files, reports the new one, let the dropped Program go, and
//     answers as a cold check.
//  3. Rewrite a kept source without naming it and invalidate again: require
//     that source parsed anew, the other kept, and the cold check's answer.
//
// @evidence contracts/testing.md#behavioral-verification The real check-serve state answers each request; its resident Program's SourceFile pointers, a weak pointer to the dropped session after a collection, and its replies, compared against a cold RunCheckWithIO, are the observed behavior.
// @evidence contracts/testing.md#independent-expectations An invalidation cannot update in place, so the reply loads; an unchanged source's text is what its parsed file holds, so the reload keeps it; a rewritten source's text differs, so it is parsed again.
// @evidence contracts/testing.md#distinguishing-cases A kept versus a re-parsed source separates lending from a cold reload, and an unnamed rewrite separates text proof from trusting the request.
// @evidence contracts/testing.md#execution-ownership The Go test owns its temporary project and closes the state.
func TestCheckServeReloadTakesUnchangedFiles(t *testing.T) {
  root := writeCheckServeProject(t, "export const value: number = 'text';\n")
  main := filepath.Join(root, "src", "main.ts")
  other := filepath.Join(root, "src", "other.ts")
  writeCheckServeFile(t, other, "export const other: number = 1;\n")
  args := []string{"--cwd", root}
  base, ok := parseHostOptions("check-serve", args, nil, nil)
  if !ok {
    t.Fatal("check-serve options rejected")
  }
  base.noEmit = true
  state := &checkServeState{base: base}
  defer state.close()

  first := serveCheckLine(t, state, checkServeRequest{})
  if first.Status != 2 || first.Telemetry.ProgramLoads != 1 {
    t.Fatalf("first cycle = %#v", first)
  }
  mainFile, otherFile := residentFile(t, state, main), residentFile(t, state, other)

  added := filepath.Join(root, "src", "added.ts")
  writeCheckServeFile(t, added, "export const added: string = 1;\n")
  dropped := weak.Make(state.session)
  reloaded := serveCheckLine(t, state, checkServeRequest{Invalidate: true})
  if reloaded.Telemetry.Reused || reloaded.Telemetry.ProgramLoads != 2 ||
    !reportsFile(reloaded.ProgramFiles, added) {
    t.Fatalf("invalidated cycle = %#v", reloaded)
  }
  if residentFile(t, state, main) != mainFile || residentFile(t, state, other) != otherFile {
    t.Fatal("the reload parsed an unchanged source again")
  }
  runtime.GC()
  if dropped.Value() != nil {
    t.Fatal("the dropped Program outlived the reload")
  }
  assertColdCheck(t, args, reloaded)

  writeCheckServeFile(t, other, "export const other: number = 'rewritten';\n")
  rewritten := serveCheckLine(t, state, checkServeRequest{Invalidate: true})
  if rewritten.Telemetry.ProgramLoads != 3 {
    t.Fatalf("second invalidated cycle = %#v", rewritten)
  }
  if residentFile(t, state, main) != mainFile {
    t.Fatal("the reload parsed an unchanged source again")
  }
  if file := residentFile(t, state, other); file == otherFile || !strings.Contains(file.Text(), "rewritten") {
    t.Fatal("a source rewritten on disk kept its old parse")
  }
  assertColdCheck(t, args, rewritten)
}

// residentFile is the resident Program's parsed file for name, read without
// running a linked hook.
func residentFile(t *testing.T, state *checkServeState, name string) *ast.SourceFile {
  t.Helper()
  if state.session == nil {
    t.Fatal("no resident Program")
  }
  want := filepath.ToSlash(name)
  for _, file := range state.session.Program().TSProgram.SourceFiles() {
    if strings.EqualFold(string(file.FileName()), want) {
      return file
    }
  }
  t.Fatalf("the resident Program lacks %s", name)
  return nil
}
