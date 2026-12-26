package utility

import (
  "os"
  "path/filepath"
  "testing"
)

// TestCheckServeNamesItsFilesOnce verifies that a resident check sends the list
// of its Program's files again only to a client that lacks it.
//
// An edit cannot change which files an updated Program has, so a list with every
// answer makes the answer as large as the project (samchon/ttsc#2771). A list
// left out although it moved would hide a new file from the watch.
//
//  1. Ask first while claiming to hold a list: the host never sent one, so it
//     sends it.
//  2. Edit with and without the claim. Keep one list and send it only to
//     the client without a copy (#3234).
//  3. Break the config, then repair it: the failed answer has no list and does
//     not say it is unchanged, and the list sent before it still counts.
//  4. Add a source: the longer list is sent although the client holds one, and
//     the next edit leaves that one out.
//     Rename it: the list is as long as the held one and is sent.
//
// @evidence contracts/testing.md#behavioral-verification The host answers over a temporary project. Slice identity distinguishes a retained file list from one regenerated for an edit.
// @evidence contracts/testing.md#independent-expectations The authored writes decide when the set of files moves.
// @evidence contracts/testing.md#distinguishing-cases A first, an updated, a failed, a repaired and a grown Program stand apart, and an equal list is asked for with and without the claim.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one small temporary project; no process starts.
func TestCheckServeNamesItsFilesOnce(t *testing.T) {
  root := writeCheckServeProject(t, "export const value: number = 1;\n")
  config, main, other := filepath.Join(root, "tsconfig.json"), filepath.Join(root, "src", "main.ts"), filepath.Join(root, "src", "other.ts")
  renamed := filepath.Join(root, "src", "renamed.ts")
  base, ok := parseHostOptions("check-serve", []string{"--cwd", root}, nil, nil)
  if !ok {
    t.Fatal("check-serve options rejected")
  }
  base.noEmit = true
  state := &checkServeState{command: "check-serve", base: base}
  defer state.close()

  const project = `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"strict":true,"noEmit":true,"types":[]},"include":["src"]}`
  writeCheckServeFile(t, config, project)
  files := 0
  for _, step := range []struct {
    name, file, text, removed string
    request                   checkServeRequest
    listed, unchanged         bool
    // grown is how many more files than before the answer lists.
    grown int
  }{
    {name: "the first answer", request: checkServeRequest{ProgramFilesHeld: true}, listed: true},
    {name: "an edit", file: main, text: "export const value: number = 2;\n", request: checkServeRequest{Changed: []string{main}, Complete: true, ProgramFilesHeld: true}, unchanged: true},
    {name: "an edit for a client without the list", file: main, text: "export const value: number = 3;\n", request: checkServeRequest{Changed: []string{main}, Complete: true}, listed: true},
    {name: "a broken config", file: config, text: "{", request: checkServeRequest{Invalidate: true, ProgramFilesHeld: true}},
    {name: "a repaired config", file: config, text: project, request: checkServeRequest{Invalidate: true, ProgramFilesHeld: true}, unchanged: true},
    {name: "a new source", file: other, text: "export const other = 1;\n", request: checkServeRequest{Invalidate: true, ProgramFilesHeld: true}, listed: true, grown: 1},
    {name: "an edit after it", file: main, text: "export const value: number = 4;\n", request: checkServeRequest{Changed: []string{main}, Complete: true, ProgramFilesHeld: true}, unchanged: true},
    {name: "a renamed source", removed: other, file: renamed, text: "export const other = 1;\n", request: checkServeRequest{Invalidate: true, ProgramFilesHeld: true}, listed: true},
    {name: "an edit after the rename", file: main, text: "export const value: number = 5;\n", request: checkServeRequest{Changed: []string{main}, Complete: true, ProgramFilesHeld: true}, unchanged: true},
  } {
    if step.removed != "" {
      if err := os.Remove(step.removed); err != nil {
        t.Fatal(err)
      }
    }
    if step.file != "" {
      writeCheckServeFile(t, step.file, step.text)
    }
    previous := state.listed
    answer := serveCheckLine(t, state, step.request)
    if len(step.request.Changed) != 0 && (!answer.Telemetry.Reused || len(previous) == 0 ||
      len(state.listed) == 0 || &state.listed[0] != &previous[0]) {
      t.Errorf("%s: rebuilt the file list after an in-place edit", step.name)
    }
    if listed := len(answer.ProgramFiles) != 0; listed != step.listed || answer.ProgramFilesUnchanged != step.unchanged {
      t.Errorf("%s: listed %t and unchanged %t, want %t and %t", step.name, listed, answer.ProgramFilesUnchanged, step.listed, step.unchanged)
    }
    if step.listed {
      if files != 0 && len(answer.ProgramFiles) != files+step.grown {
        t.Errorf("%s: %d files after %d", step.name, len(answer.ProgramFiles), files)
      }
      files = len(answer.ProgramFiles)
    }
  }
}
