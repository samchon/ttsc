package inputledger

import (
  "path/filepath"
  "testing"
)

// TestARepeatedQuestionNamesWhatChanged verifies that a question with two
// answers ends the proof under the name of that question.
//
// The name is published in a graph and says why a generation cannot be reused.
//
//  1. Give each question two answers and require its own failure.
//  2. Give it the same answer twice and require none.
//
// @evidence contracts/testing.md#behavioral-verification Calls Observation.Merge with literal answers and reads its failure.
// @evidence contracts/testing.md#independent-expectations Each row names the failure of the question that it asks.
// @evidence contracts/testing.md#distinguishing-cases A read differs in its success and in its text, and a listing in its members and in its links. Every row also merges with itself.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over values; it opens no file and starts no process.
func TestARepeatedQuestionNamesWhatChanged(t *testing.T) {
  members := func(links []string, directories ...string) Observation {
    return Observation{DirectoryLinks: links, AccessibleEntries: &Entries{Directories: directories, Files: []string{}}}
  }
  file := Observation{AccessibleEntries: &Entries{Directories: []string{}, Files: []string{"alpha"}}}
  yes, no, fileKind, missingKind := true, false, "file", "missing"
  for _, row := range []struct {
    name          string
    first, second Observation
    want          Failure
  }{
    {"a new member", members(nil, "alpha"), members(nil, "alpha", "beta"), FailureAccessibleEntriesChanged},
    {"another file", file, Observation{AccessibleEntries: &Entries{Directories: []string{}, Files: []string{"beta"}}}, FailureAccessibleEntriesChanged},
    {"a file that became a directory", file, members(nil, "alpha"), FailureAccessibleEntriesChanged},
    {"a member that became a link", members([]string{}, "alpha"), members([]string{"alpha"}, "alpha"), FailureAccessibleEntriesChanged},
    {"unknown links beside none", members(nil, "alpha"), members([]string{}, "alpha"), FailureAccessibleEntriesChanged},
    {"a new directory", Observation{DirectoryExists: &no}, Observation{DirectoryExists: &yes}, FailureDirectoryExistsChanged},
    {"a new file", Observation{FileExists: &no}, Observation{FileExists: &yes}, FailureFileExistsChanged},
    {"a read that succeeds later", Observation{ReadFile: &Read{}}, Observation{ReadFile: &Read{OK: true, Hash: "a"}}, FailureContentChanged},
    {"another text", Observation{ReadFile: &Read{OK: true, Hash: "a"}}, Observation{ReadFile: &Read{OK: true, Hash: "b"}}, FailureContentChanged},
    {"a new target", Observation{Realpath: &Realpath{}}, Observation{Realpath: &Realpath{OK: true, Path: filepath.Join(t.TempDir(), "target")}}, FailureRealpathChanged},
    {"another target", Observation{Realpath: &Realpath{OK: true, Path: "/one"}}, Observation{Realpath: &Realpath{OK: true, Path: "/two"}}, FailureRealpathChanged},
    {"another kind", Observation{Stat: &missingKind}, Observation{Stat: &fileKind}, FailureStatChanged},
  } {
    if _, failure := row.first.Merge(row.second); failure != row.want {
      t.Errorf("%s: failure %q, want %q", row.name, failure, row.want)
    }
    for _, answer := range []Observation{row.first, row.second} {
      if again, failure := answer.Merge(answer); failure != "" || !again.Equal(answer) {
        t.Errorf("%s: the same answer twice gave %+v, %q", row.name, again, failure)
      }
    }
  }
}
