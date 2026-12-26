package compiler_test

import (
  "bytes"
  "context"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationTracksExchangedTargets verifies that keeping the set
// of dependencies does not prove the binding of each import (#3225).
//
//  1. Re-export two package imports and check the types in a separate reader.
//  2. Exchange only their package mappings. Restore with and without the
//     private record and require the reader to report both mismatches.
//  3. Restore the new answer unchanged, then exchange the mappings back.
//
// @evidence contracts/testing.md#behavioral-verification Each private restoration crosses the build information byte boundary. The reader imports only the barrel.
// @evidence contracts/testing.md#independent-expectations A number and a string fail both assignments when reversed. Neither the providers nor the unrelated source changes.
// @evidence contracts/testing.md#distinguishing-cases A set loses the swap, blanket rejection rechecks the stable generation, and the reverse swap exposes stale errors.
// @evidence contracts/testing.md#execution-ownership The compiler and package metadata use one in-memory project. No subprocess runs.
func TestResidentCompilationTracksExchangedTargets(t *testing.T) {
  ctx := context.Background()
  const anchor = "/project/state.tsbuildinfo"
  project := newResidentProject(t, []string{"--noEmit"})
  project.configure(`"strict":true`)
  project.disk.write("/project/src/a.ts", "export const value: number = 1;")
  project.disk.write("/project/src/b.ts", "export const value: string = 'b';")
  project.disk.write("/project/src/barrel.ts", "export { value as left } from '#left'; export { value as right } from '#right';")
  project.disk.write("/project/src/reader.ts", "import { left, right } from './barrel'; export const a: number = left; export const b: string = right;")
  project.edit("src/other.ts", 0)
  load := func(left, right string) *Program {
    t.Helper()
    project.disk.write("/project/package.json", `{"type":"module","imports":{"#left":"./src/`+left+`.ts","#right":"./src/`+right+`.ts"}}`)
    if result := project.host.Compile(ResidentChange{}); result.Declined {
      t.Fatal("declined project")
    }
    return project.program()
  }
  check := func(program *Program, data []byte, errors, checked int) []byte {
    t.Helper()
    var state ResidentDiagnostics
    if data != nil && !state.LoadBuildInfo(program.CommandLine(), program.Host(), anchor, data) {
      t.Fatal("declined snapshot")
    }
    found := state.Diagnostics(ctx, program)
    if errors == 2 && len(found) == 0 {
      t.Fatal("exchange lost both reader errors")
    }
    if len(found) != errors {
      t.Fatalf("got %v, want %d type errors", found, errors)
    }
    for _, diagnostic := range found {
      if diagnostic.Code() != 2322 || diagnostic.File() == nil || diagnostic.File().FileName() != "/project/src/reader.ts" {
        t.Fatalf("unexpected report: %v", diagnostic)
      }
    }
    if checked >= 0 && state.Checked() != checked {
      t.Errorf("checked %d files, want %d: %v", state.Checked(), checked, state.CheckedPaths())
    }
    next, err := state.WriteBuildInfo(ctx, anchor)
    if err != nil {
      t.Fatal(err)
    }
    if len(next) == 0 {
      return data
    }
    return next
  }
  initial := load("a", "b")
  saved := check(initial, nil, 0, -1)
  if len(saved) == 0 {
    t.Fatal("no build information")
  }
  check(initial, saved, 0, 0)
  swapped := load("b", "a")
  updated := check(swapped, saved, 2, 2)
  plain, _, _ := bytes.Cut(saved, []byte{'\n'})
  check(swapped, plain, 2, 2)
  check(swapped, updated, 2, 0)
  check(load("a", "b"), updated, 0, 2)
}
