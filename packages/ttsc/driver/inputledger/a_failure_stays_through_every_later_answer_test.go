package inputledger

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestAFailureStaysThroughEveryLaterAnswer verifies that a ledger refuses a path
// for good once two answers about it contradict each other, however they came
// together.
//
// A stored result is reused while its proof stands. A failure that a later
// agreement or another ledger removes would prove output of two disk states.
//
//  1. Give one ledger two answers in both orders, and give them to two ledgers
//     that are merged.
//  2. Require the authored reason, or both answers in one proof. Repeat both
//     answers and require the same.
//  3. Merge the ledger into a third one, and require its reason there as well.
//
// @evidence contracts/testing.md#behavioral-verification Ledgers take literal answers by Observe and Merge, and their proofs are read.
// @evidence contracts/testing.md#independent-expectations A path is a file, a directory or missing, which fixes the outcome of each row.
// @evidence contracts/testing.md#distinguishing-cases One question with two answers, two questions that exclude each other and two that agree stand beside each other. The pairs themselves are judged by the units of Observation.Merge.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over literal answers. It reads no file and starts no process.
func TestAFailureStaysThroughEveryLaterAnswer(t *testing.T) {
  path := filepath.Join(t.TempDir(), "input")
  yes, no := true, false
  file, directory, missing := "file", "directory", "missing"
  for _, row := range []struct {
    name          string
    first, second Observation
    want          Failure
  }{
    {"another kind", Observation{Stat: &file}, Observation{Stat: &missing}, FailureStatChanged},
    {"a directory with a text", Observation{Stat: &directory}, Observation{ReadFile: &Read{OK: true, Hash: "a"}}, FailurePredicateConflict},
    {"a directory that is no file", Observation{DirectoryExists: &yes}, Observation{FileExists: &no}, ""},
  } {
    both, failure := row.first.Merge(row.second)
    if failure != row.want {
      t.Errorf("%s: the answers have the failure %q, want %q", row.name, failure, row.want)
    }
    for _, order := range [][2]Observation{{row.first, row.second}, {row.second, row.first}} {
      single, merged, other := New(osvfs.FS()), New(osvfs.FS()), New(osvfs.FS())
      single.Observe(path, order[0])
      single.Observe(path, order[1])
      merged.Observe(path, order[0])
      other.Observe(path, order[1])
      merged.Merge(other)
      for name, ledger := range map[string]*Ledger{"one ledger": single, "two ledgers": merged} {
        for _, moment := range []string{"at once", "after both answers came again"} {
          proof, failure := ledger.Prove(path)
          if failure != row.want {
            t.Errorf("%s, %s, %s: failure %q, want %q", row.name, name, moment, failure, row.want)
          }
          if row.want == "" && !proof.Equal(both) {
            t.Errorf("%s, %s, %s: the proof is %+v, want %+v", row.name, name, moment, proof, both)
          }
          ledger.Observe(path, order[0])
          ledger.Observe(path, order[1])
        }
      }
      last := New(osvfs.FS())
      last.Observe(path, order[0])
      last.Merge(single)
      if _, failure := last.Prove(path); failure != row.want {
        t.Errorf("%s: a third ledger has the failure %q, want %q", row.name, failure, row.want)
      }
    }
  }
}
