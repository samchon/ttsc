package utility

import (
  "os"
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
//  4. Let an import find a member that the last load missed, then remove a member
//     and write it back around a cycle that is not told: the host whose cycle
//     resolved without the file says so (samchon/ttsc#2884).
//  5. Require every question to leave the counts of loads and updates alone.
//
// @evidence contracts/testing.md#behavioral-verification The real host state answers each request line over a temporary project.
// @evidence contracts/testing.md#independent-expectations The authored writes say whether the disk has the text the last cycle read.
// @evidence contracts/testing.md#distinguishing-cases Check and build hosts; a loaded, an updated, a restored and a marked text, a path outside the Program and a relative one; an import that found nothing and one the emit alone missed, beside a file it did not concern.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over small temporary projects; no process starts.
func TestCheckServeTellsWhenTheDiskDiffersFromItsProgram(t *testing.T) {
  const first, second = "export const value: number = 1;\n", "export const value: number = 2;\n"
  for _, command := range []string{"check-serve", "build-serve"} {
    root := t.TempDir()
    writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"types":[],"module":"esnext","moduleResolution":"bundler","rootDir":"src","outDir":"dist"},"include":["src"]}`)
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

    // The manifest decides an import, so a member of the same text is found
    // only after the host resolved without it.
    reader := filepath.Join(root, "src", "reader.ts")
    writeCheckServeFile(t, reader, "import { value } from \"./main\";\nimport { value as named } from \"#main\";\nexport const all = [value, named];\n")
    serveCheckLine(t, state, checkServeRequest{Invalidate: true})
    ask("an import that finds nothing", "same", main)
    writeCheckServeFile(t, filepath.Join(root, "package.json"), `{"name":"project","imports":{"#main":"./src/main.ts"}}`)
    ask("an import that finds the file by now", "moved", main)
    ask("a file beside it", "same", reader)
    serveCheckLine(t, state, checkServeRequest{Invalidate: true})
    ask("an import resolved again", "same", main)

    // The host is not told that the file left. A check keeps what it resolved,
    // and an emit resolves again.
    if err := os.Remove(main); err != nil {
      t.Fatal(err)
    }
    serveCheckLine(t, state, checkServeRequest{Complete: true})
    writeCheckServeFile(t, main, first)
    ask("a file gone during the last cycle", map[bool]string{true: "same", false: "moved"}[base.noEmit], main)
    ask("a file beside the one gone", "same", reader)
    serveCheckLine(t, state, checkServeRequest{Complete: true})
    ask("a cycle that had the file", "same", main)
    state.close()
  }
}
