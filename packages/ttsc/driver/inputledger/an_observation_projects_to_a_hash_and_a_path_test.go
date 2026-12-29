package inputledger

import (
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// TestAnObservationProjectsToAHashAndAPath verifies the pair that older readers
// of a graph compare, for each kind of answer.
//
// A wrong pair lets such a reader keep output of another disk state, and a
// missing reason hides why it has to build again.
//
//  1. Project each combination of answers to its hash and physical path or to its
//     failure.
//
// @evidence contracts/testing.md#behavioral-verification Calls Observation.Legacy with literal answers and reads all three results.
// @evidence contracts/testing.md#independent-expectations Each row states the pair or the failure. A directory has the published digest of the host protocol.
// @evidence contracts/testing.md#distinguishing-cases A text, a directory, a file that was never read and an absence each stand beside the same answer without a physical path or by another question.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over values; it opens no file and starts no process.
func TestAnObservationProjectsToAHashAndAPath(t *testing.T) {
  here := filepath.Join(t.TempDir(), "here")
  found, lost := &Realpath{OK: true, Path: here}, &Realpath{}
  text, unreadable := &Read{OK: true, Hash: "a"}, &Read{}
  yes, no := true, false
  file, directory, missing := "file", "directory", "missing"
  for _, row := range []struct {
    name        string
    observation Observation
    hash        string
    failure     Failure
  }{
    {"text", Observation{ReadFile: text, Realpath: found}, "a", ""},
    {"text without a physical path", Observation{ReadFile: text}, "", FailureRealpathUnavailable},
    {"text with a lost physical path", Observation{ReadFile: text, Realpath: lost}, "", FailureRealpathUnavailable},
    {"an existing directory", Observation{DirectoryExists: &yes, Realpath: found}, configevaluations.DirectoryDigest, ""},
    {"a directory that is no file", Observation{FileExists: &no, DirectoryExists: &yes, Realpath: found}, configevaluations.DirectoryDigest, ""},
    {"a stat directory", Observation{Stat: &directory, Realpath: found}, configevaluations.DirectoryDigest, ""},
    {"a directory without a physical path", Observation{DirectoryExists: &yes}, "", FailureRealpathUnavailable},
    {"a directory with a lost physical path", Observation{Stat: &directory, Realpath: lost}, "", FailureRealpathUnavailable},
    {"an unread file", Observation{FileExists: &yes, Realpath: found}, "", FailureContentUnavailable},
    {"an unread stat file", Observation{Stat: &file, Realpath: found}, "", FailureContentUnavailable},
    {"an unreadable file", Observation{FileExists: &yes, ReadFile: unreadable}, "", FailureContentUnavailable},
    {"stat missing", Observation{Stat: &missing}, "", ""},
    {"no file", Observation{FileExists: &no}, "", ""},
    {"no directory", Observation{DirectoryExists: &no}, "", ""},
    {"no text", Observation{ReadFile: unreadable}, "", ""},
    {"members alone", Observation{AccessibleEntries: &Entries{Directories: []string{}, Files: []string{"a.ts"}}}, "", FailureUnsupportedInputKind},
  } {
    hash, realpath, failure := row.observation.Legacy()
    if failure != row.failure || (hash != nil) != (row.hash != "") || (realpath != nil) != (hash != nil) {
      t.Errorf("%s: hash=%v realpath=%v failure=%q, want %q", row.name, hash, realpath, failure, row.failure)
    } else if hash != nil && (*hash != row.hash || *realpath != here) {
      t.Errorf("%s: hash=%q realpath=%q", row.name, *hash, *realpath)
    }
  }
}
