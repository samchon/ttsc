package compiler_test

import (
  "bytes"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRefreshesImportExtensions verifies that a package
// export can change the legality of an unchanged TypeScript import (#3320).
//
//  1. Map the full name to a file and record the clean result.
//  2. Capture the extension with a wildcard and require TS5097.
//  3. Restore the exact mapping and require a clean result again. Repeat
//     both changes from plain and private build information.
//
// @evidence contracts/testing.md#behavioral-verification Resident requests and restored diagnostic queries read real package exports on an in-memory disk.
// @evidence contracts/testing.md#independent-expectations A fresh upstream command checks each resident result. Only the wildcard should make the import supply the extension.
// @evidence contracts/testing.md#distinguishing-cases The importer has a single resolution and the same target throughout. Unchanged private restorations must check no files.
// @evidence contracts/testing.md#execution-ownership The Go unit owns both compilers and the serialized snapshots. No external process or filesystem participates.
func TestResidentCompilationRefreshesImportExtensions(t *testing.T) {
  const anchor = "/project/state.tsbuildinfo"
  const folder = "/project/node_modules/pkg/"
  const exact = `{"./value.ts":"./value.ts"}`
  const wildcard = `{"./*":"./*"}`
  project := newResidentProject(t, nil)
  project.configure(`"noEmit":true,"declaration":false,"allowJs":false,"noImplicitAny":true`)
  project.edit("src/other.ts", 0)
  project.disk.write("/project/src/a.ts", "import { x } from 'pkg/value.ts'; export const y = x;\n")
  project.disk.write(folder+"value.ts", "export const x = 1;\n")
  var previous []byte
  compile := func(stage, exports string, want int) {
    t.Helper()
    project.disk.write(folder+"package.json", `{"name":"pkg","version":"1.0.0","exports":`+exports+`}`)
    result := project.compile(stage, ResidentChange{Invalidate: true})
    if (want == 0 && result.Status != 0) || (want == 1 && !strings.Contains(result.Output, "TS5097")) {
      t.Fatalf("%s: unexpected diagnostics %q", stage, result.Output)
    }
    program := project.program()
    restore := func(data []byte, checked int) {
      t.Helper()
      var state ResidentDiagnostics
      if !state.LoadBuildInfo(program.CommandLine(), program.Host(), anchor, data) {
        t.Fatalf("%s: declined build information", stage)
      }
      found := state.Diagnostics(t.Context(), program)
      if len(found) != want || want == 1 && found[0].Code() != 5097 {
        t.Fatalf("%s: unexpected restored diagnostics %v", stage, found)
      }
      if state.Checked() != checked {
        t.Errorf("%s: checked %d files, want %d: %v", stage, state.Checked(), checked, state.CheckedPaths())
      }
    }
    if previous != nil {
      if result.Checked != 1 {
        t.Errorf("%s: checked %d files, want only the importer", stage, result.Checked)
      }
      restore(previous, 1)
      plain, _, _ := bytes.Cut(previous, []byte{'\n'})
      restore(plain, 1)
    }
    var current ResidentDiagnostics
    current.Diagnostics(t.Context(), program)
    saved, err := current.WriteBuildInfo(t.Context(), anchor)
    if err != nil || len(saved) == 0 {
      t.Fatalf("%s: wrote %d bytes of build information, error %v", stage, len(saved), err)
    }
    restore(saved, 0)
    previous = saved
  }
  compile("exact export", exact, 0)
  compile("wildcard export", wildcard, 1)
  compile("restore exact export", exact, 0)
  if again := project.compile("unchanged", ResidentChange{Complete: true}); again.Checked != 0 {
    t.Errorf("checked %d files on an unchanged request", again.Checked)
  }
}
