package utility

import (
  "path/filepath"
  "testing"
)

// TestCheckServeTellsWhenTheDiskDiffersFromItsProgram verifies a resident host
// compares the texts its Program holds with the disk, without a cycle.
//
// A file that changed for a moment while a build read it leaves that text in the
// host, and the watch sees only equal bytes (samchon/ttsc#2881). A comparison
// that finds a difference where none is would let such a watch build forever.
//
//  1. Ask before any Program exists: the host cannot tell.
//  2. Load a project, then write a source, a source behind a byte order mark and
//     one the host updated in place: each answers by its text alone.
//  3. Ask about a path outside the Program, alone and beside a changed file.
//  4. Require every question to leave the counts of loads and updates alone.
//
// @evidence contracts/testing.md#behavioral-verification The real host state answers each request line over a temporary project.
// @evidence contracts/testing.md#independent-expectations The authored writes say whether the disk has the text the last cycle read.
// @evidence contracts/testing.md#distinguishing-cases Check and build hosts; a loaded, an updated, a restored and a marked text, a path outside the Program and a relative one.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over small temporary projects; no process starts.
func TestCheckServeTellsWhenTheDiskDiffersFromItsProgram(t *testing.T) {
  const first, second = "export const value: number = 1;\n", "export const value: number = 2;\n"
  for _, command := range []string{"check-serve", "build-serve"} {
    root := t.TempDir()
    writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"types":[],"rootDir":"src","outDir":"dist"},"include":["src"]}`)
    main, outside := filepath.Join(root, "src", "main.ts"), filepath.Join(root, "outside.ts")
    writeCheckServeFile(t, main, first)
    base, ok := parseHostOptions(command, []string{"--cwd", root}, nil, nil)
    if !ok {
      t.Fatalf("%s options rejected", command)
    }
    base.noEmit = command == "check-serve"
    state := &checkServeState{command: command, base: base}
    ask := func(name, want string, paths ...string) {
      t.Helper()
      loads, updates := state.loads, state.updates
      answer := serveCheckLine(t, state, checkServeRequest{Candidates: paths})
      if answer.Membership != want || !answer.AnswersCandidates || answer.Status != 0 {
        t.Errorf("%s: %s: %+v, want %s", command, name, answer, want)
      }
      if state.loads != loads || state.updates != updates {
        t.Errorf("%s: %s: the question moved the Program", command, name)
      }
    }
    ask("no Program", "unknown", main)
    if loaded := serveCheckLine(t, state, checkServeRequest{}); loaded.Status != 0 || !loaded.AnswersCandidates || loaded.Membership != "" {
      t.Fatalf("%s: the first cycle: %+v", command, loaded)
    }
    ask("the loaded text", "same", main)
    ask("a path outside", "unknown", main, outside)
    ask("a relative path", "unknown", "main.ts")
    writeCheckServeFile(t, main, second)
    ask("another text", "moved", main)
    ask("another text beside a path outside", "moved", outside, main)
    writeCheckServeFile(t, main, "\ufeff"+first)
    ask("a byte order mark", "same", main)
    writeCheckServeFile(t, main, second)
    if edited := serveCheckLine(t, state, checkServeRequest{Changed: []string{main}, Complete: true}); !edited.Telemetry.Reused {
      t.Fatalf("%s: the edit: %+v", command, edited)
    }
    ask("the updated text", "same", main)
    writeCheckServeFile(t, main, first)
    ask("the text before the update", "moved", main)
    state.close()
  }
}
