package utility

import (
  "bytes"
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
//  4. Ask about a manifest that an import made a member: the host cannot tell what
//     else it moves. Then remove a member and write it back around a cycle that is
//     not told: the emit resolves as the held Program did, so its output is the
//     same and so is the answer (samchon/ttsc#2884).
//  5. Require every question to leave the counts of loads and updates alone.
//
// @evidence contracts/testing.md#behavioral-verification The real host state answers each request line over a temporary project.
// @evidence contracts/testing.md#independent-expectations The authored writes say whether the disk has the text the last cycle read.
// @evidence contracts/testing.md#distinguishing-cases Check and build hosts; a loaded, an updated, a restored and a marked text, a path outside the Program and a relative one; a manifest inside, alone and beside a changed file; a member that is gone while a cycle emits.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over small temporary projects; no process starts.
func TestCheckServeTellsWhenTheDiskDiffersFromItsProgram(t *testing.T) {
  const first, second = "export const value: number = 1;\n", "export const value: number = 2;\n"
  for _, command := range []string{"check-serve", "build-serve"} {
    root := t.TempDir()
    writeCheckServeFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"types":[],"module":"esnext","moduleResolution":"bundler","resolveJsonModule":true,"rootDir":"src","outDir":"dist"},"include":["src"]}`)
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

    // Only the resolved module says that the re-exported name is a type, which
    // the output leaves out.
    shape, manifest := filepath.Join(root, "src", "shape.ts"), filepath.Join(root, "src", "package.json")
    reader, output := filepath.Join(root, "src", "reader.ts"), filepath.Join(root, "dist", "reader.js")
    const declared = "export interface Shape {\n  side: number;\n}\n"
    writeCheckServeFile(t, shape, declared)
    writeCheckServeFile(t, manifest, `{"name":"nested"}`)
    writeCheckServeFile(t, reader, "import manifest from \"./package.json\";\nexport { Shape } from \"./shape\";\nexport const name: string = manifest.name;\n")
    if loaded := serveCheckLine(t, state, checkServeRequest{Invalidate: true}); loaded.Status != 0 {
      t.Fatalf("%s: the re-export: %+v", command, loaded)
    }
    ask("a manifest that is a member", "unknown", manifest)
    writeCheckServeFile(t, main, second)
    ask("a manifest beside another text", "moved", manifest, main)
    writeCheckServeFile(t, main, first)

    // The host is not told that the file left. Its emit resolves again, and finds
    // what the Program's own load found.
    var emitted []byte
    if !base.noEmit {
      var err error
      if emitted, err = os.ReadFile(output); err != nil || bytes.Contains(emitted, []byte("./shape")) {
        t.Fatalf("%s: the first output: %v %s", command, err, emitted)
      }
      if err := os.Remove(output); err != nil {
        t.Fatal(err)
      }
    }
    if err := os.Remove(shape); err != nil {
      t.Fatal(err)
    }
    if cycle := serveCheckLine(t, state, checkServeRequest{Complete: true}); cycle.Status != 0 {
      t.Errorf("%s: a cycle without the file: %+v", command, cycle)
    }
    writeCheckServeFile(t, shape, declared)
    ask("a file gone during the last cycle", "same", shape)
    if !base.noEmit {
      if again, err := os.ReadFile(output); err != nil || !bytes.Equal(again, emitted) {
        t.Errorf("%s: the output of a cycle without the file: %v %s, want %s", command, err, again, emitted)
      }
    }
    state.close()
  }
}
