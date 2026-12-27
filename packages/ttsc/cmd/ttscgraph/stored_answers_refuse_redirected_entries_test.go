package main

import (
  "bytes"
  "os"
  "path/filepath"
  "runtime"
  "testing"
  "time"
)

// TestStoredAnswersRefuseRedirectedEntries verifies that graph storage cannot
// read, touch or change a second owner's answer through a link (#3453).
//
//  1. Move a valid answer aside and link its directory, an ancestor or the
//     file itself to that copy. Date the copy before the request.
//  2. Refuse restoration and attempt an edit and a whole replacement.
//     Check the original bytes, timestamp and link after each operation.
//  3. Restore the ordinary path, rebuild and reuse the new answer.
//
// @evidence contracts/testing.md#behavioral-verification The real storage operations run between snapshots of a live project. The test reads the displaced file after restore, append and replacement.
// @evidence contracts/testing.md#independent-expectations The original graph still matches every input when redirected. No cache operation owns the other file, even if its content proves the answer.
// @evidence contracts/testing.md#distinguishing-cases The graph directory and its parent use a junction on Windows and a symbolic link elsewhere. A hard link exposes a regular file. POSIX also checks a file symlink.
// @evidence contracts/testing.md#execution-ownership Go unit with a temporary installation and in-process graph sessions. Directory links use the platform fixture and no external command.
func TestStoredAnswersRefuseRedirectedEntries(t *testing.T) {
  cases := []string{"graph directory", "parent", "hard link"}
  if runtime.GOOS != "windows" {
    cases = append(cases, "file link")
  }
  for _, kind := range cases {
    answers, session, _ := storedProject(t)
    entry := answers.path
    switch kind {
    case "graph directory":
      entry = filepath.Dir(entry)
    case "parent":
      entry = filepath.Dir(filepath.Dir(entry))
    }
    moved := entry + "-held"
    if err := os.Rename(entry, moved); err != nil {
      t.Fatal(err)
    }
    switch kind {
    case "hard link":
      if err := os.Link(moved, entry); err != nil {
        t.Fatal(err)
      }
    case "file link":
      if err := os.Symlink(moved, entry); err != nil {
        t.Fatal(err)
      }
    default:
      createAuxiliaryDirectoryLink(t, moved, entry)
    }
    outside := moved + answers.path[len(entry):]
    before, err := os.ReadFile(outside)
    if err != nil {
      t.Fatal(err)
    }
    whole, _, ok := readStoredStep(before)
    if !ok {
      t.Fatal("missing initial record")
    }
    stamp := time.Unix(499162500, 0)
    if err := os.Chtimes(outside, stamp, stamp); err != nil {
      t.Fatal(err)
    }
    unchanged := func(operation string) {
      t.Helper()
      after, err := os.ReadFile(outside)
      if err != nil || !bytes.Equal(after, before) {
        t.Errorf("%s changed the bytes through a %s: %v", operation, kind, err)
      }
      info, err := os.Stat(outside)
      if err != nil || !info.ModTime().Equal(stamp) {
        t.Errorf("%s changed the date through a %s: %v", operation, kind, err)
      }
      if !sameDirectory(answers.path, outside) {
        t.Errorf("%s replaced a %s", operation, kind)
      }
    }
    if restored := answers.restore(nil); restored != nil {
      restored.Close()
      t.Errorf("followed a redirected %s", kind)
    }
    unchanged("restore")
    writeGraphFile(t, filepath.Join(answers.cwd, "src", "index.ts"), "export class AfterEdit {}\n")
    recordSnapshot(t, answers, session, serveModeIncremental)
    unchanged("append")
    answers.replace(whole)
    unchanged("replace")
    if err := os.Remove(entry); err != nil {
      t.Fatal(err)
    }
    if err := os.Rename(moved, entry); err != nil {
      t.Fatal(err)
    }
    if !t.Failed() {
      checkStoredRecovery(t, answers, session.graphStore)
    }
  }
}
