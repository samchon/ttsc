package linthost

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestCheckServeReusesProgramFileNames verifies that compatible edits keep
// one ordered list even when the client needs another copy (#3260).
//
//  1. Load a project whose only root imports a second file.
//  2. Change a value with and without the client's copy of the list.
//  3. Switch to a different import and require a new list of the same length.
//  4. Keep it across an edit and a lint config failure, then close the state.
//
// @evidence contracts/testing.md#behavioral-verification Real check-serve cycles report the ordered names. Slice identity detects rebuilding an equal list for a client without a copy.
// @evidence contracts/testing.md#independent-expectations Only the authored import selects a dependency. A numeric edit leaves every member and its position unchanged.
// @evidence contracts/testing.md#distinguishing-cases The client can hold or lack a list. Switching imports changes membership without changing length. A failed lint configuration keeps the list until close.
// @evidence contracts/testing.md#execution-ownership The Go unit owns a temporary project and calls its resident state in process. No daemon starts.
func TestCheckServeReusesProgramFileNames(t *testing.T) {
  runBesideOthers(t)
  root := seedLintProject(t, "import { x } from './a'; export const y = x + 1;\n")
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  main := filepath.Join(root, "src", "main.ts")
  a := filepath.Join(root, "src", "a.ts")
  b := filepath.Join(root, "src", "b.ts")
  writeFile(t, a, "export const x = 1;\n")
  writeFile(t, b, "export const x = 2;\n")
  opts, err := parseFixtureFlags("check-serve", []string{"--cwd", root, "--plugins-json", lintManifest(t)}, nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  opts.noEmit = true
  state := &residentCheckState{}
  t.Cleanup(func() {
    state.close()
    if state.listed != nil {
      t.Error("closed project retained its file list")
    }
  })
  first := state.cycle(opts, serveCheckRequest{})
  if first.Status != 0 || !containsFile(first.ProgramFiles, a) || containsFile(first.ProgramFiles, b) {
    t.Fatalf("first membership: %#v", first)
  }
  edit := func(text string, held bool) serveCheckResponse {
    t.Helper()
    writeFile(t, main, text)
    reply := state.cycle(opts, serveCheckRequest{Changed: []string{main}, Complete: true, ProgramFilesHeld: held})
    if reply.Status != 0 {
      t.Fatal(reply.Stderr)
    }
    return reply
  }
  same := edit("import { x } from './a'; export const y = x + 2;\n", true)
  if !same.Telemetry.Reused || !same.ProgramFilesUnchanged || same.ProgramFiles != nil {
    t.Fatalf("held list: %#v", same)
  }
  check := func(reply serveCheckResponse, previous []string) {
    t.Helper()
    if !reply.Telemetry.Reused || reply.ProgramFilesUnchanged || !slices.Equal(reply.ProgramFiles, previous) {
      t.Fatalf("unheld list: %#v", reply)
    }
    if &reply.ProgramFiles[0] != &previous[0] {
      t.Fatal("compatible edit rebuilt the file list")
    }
  }
  check(edit("import { x } from './a'; export const y = x + 3;\n", false), first.ProgramFiles)
  moved := edit("import { x } from './b'; export const y = x + 3;\n", true)
  if moved.ProgramFilesUnchanged || len(moved.ProgramFiles) != len(first.ProgramFiles) ||
    !containsFile(moved.ProgramFiles, b) || containsFile(moved.ProgramFiles, a) {
    t.Fatalf("changed membership: %#v", moved)
  }
  check(edit("import { x } from './b'; export const y = x + 4;\n", false), moved.ProgramFiles)
  writeFile(t, filepath.Join(root, "lint.config.json"), "{ broken")
  failed := state.cycle(opts, serveCheckRequest{})
  if failed.Status != 2 || !slices.Equal(failed.ProgramFiles, moved.ProgramFiles) ||
    &failed.ProgramFiles[0] != &moved.ProgramFiles[0] {
    t.Fatalf("lint config failure lost the file list: %#v", failed)
  }
}
