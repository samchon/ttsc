package linthost

import (
  "path/filepath"
  "reflect"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestInputObservationsKeepEveryContradiction verifies which two answers about
// one path can both be true, and that a refused path stays refused.
//
// A stored check result is reused while every recorded answer still holds. Two
// answers that cannot hold together prove that the disk changed while the
// Program was built.
//
//  1. Give one ledger two answers in both orders, then repeat both of them.
//  2. Give the answers to two ledgers and merge those.
//  3. Require the authored reason, or both answers in one proof.
//
// @evidence contracts/testing.md#behavioral-verification The ledger takes, merges and publishes the answers as it does for a compiler and for a kept result.
// @evidence contracts/testing.md#independent-expectations A path is a file, a directory or missing, and only a file has text and only a directory has entries. That fixes every row.
// @evidence contracts/testing.md#distinguishing-cases Each kind of answer contradicts itself and each other kind, and every pair that can hold together stands beside them.
// @evidence contracts/testing.md#execution-ownership Answers are authored in memory, and no input is read.
func TestInputObservationsKeepEveryContradiction(t *testing.T) {
  type answer = transformInputObservation
  file := func(exists bool) answer { return answer{FileExists: &exists} }
  directory := func(exists bool) answer { return answer{DirectoryExists: &exists} }
  stat := func(kind string) answer { return answer{Stat: &kind} }
  text := func(hash string) answer {
    return answer{ReadFile: &transformInputReadObservation{OK: true, Hash: hash}}
  }
  unread := answer{ReadFile: &transformInputReadObservation{}}
  realpath := func(path string) answer { return answer{Realpath: realpathObservation(path)} }
  entries := func(directories, files []string) answer {
    return answer{AccessibleEntries: &transformInputEntriesObservation{Directories: directories, Files: files}}
  }
  a, b := []string{"a"}, []string{"b"}
  linked := func(links []string) answer {
    listing := entries(a, nil)
    listing.DirectoryLinks = links
    return listing
  }
  listed, empty := entries(nil, a), entries(nil, nil)

  path := filepath.Join(t.TempDir(), "input")
  for _, row := range []struct {
    name          string
    first, second answer
    want          inputProofFailure
  }{
    // One question with two answers.
    {"a file came or went", file(true), file(false), inputProofFileExistsChanged},
    {"a directory came or went", directory(true), directory(false), inputProofDirectoryExistsChanged},
    {"another kind", stat("file"), stat("missing"), inputProofStatChanged},
    {"another text", text("one"), text("two"), inputProofContentChanged},
    {"a text and a failed read", text(""), unread, inputProofContentChanged},
    {"another physical path", realpath("/one"), realpath("/two"), inputProofRealpathChanged},
    {"a physical path and none", realpath("/one"), realpath(""), inputProofRealpathChanged},
    {"another file in the listing", listed, entries(nil, b), inputProofAccessibleEntriesChanged},
    {"another directory in the listing", entries(a, nil), entries(b, nil), inputProofAccessibleEntriesChanged},
    {"a file listed as a directory", listed, entries(a, nil), inputProofAccessibleEntriesChanged},
    {"a directory that became a link", linked([]string{}), linked(a), inputProofAccessibleEntriesChanged},
    {"unknown links and none", linked(nil), linked([]string{}), inputProofAccessibleEntriesChanged},

    // Two questions whose answers exclude each other.
    {"a file that is a directory", file(true), directory(true), inputProofPredicateConflict},
    {"a directory kind and a file", stat("directory"), file(true), inputProofPredicateConflict},
    {"a directory kind and no directory", stat("directory"), directory(false), inputProofPredicateConflict},
    {"a file kind and no file", stat("file"), file(false), inputProofPredicateConflict},
    {"a file kind and a directory", stat("file"), directory(true), inputProofPredicateConflict},
    {"a missing path and a file", stat("missing"), file(true), inputProofPredicateConflict},
    {"a missing path and a directory", stat("missing"), directory(true), inputProofPredicateConflict},
    {"an unknown kind", stat("socket"), file(false), inputProofPredicateConflict},
    {"a text and no file", text("one"), file(false), inputProofPredicateConflict},
    {"a text and a directory", text("one"), directory(true), inputProofPredicateConflict},
    {"a text and a directory kind", text("one"), stat("directory"), inputProofPredicateConflict},
    {"a text and a missing path", text("one"), stat("missing"), inputProofPredicateConflict},
    {"entries and a file", listed, file(true), inputProofPredicateConflict},
    {"entries and no directory", listed, directory(false), inputProofPredicateConflict},
    {"directory entries and no directory", entries(a, nil), directory(false), inputProofPredicateConflict},
    {"entries and a file kind", listed, stat("file"), inputProofPredicateConflict},
    {"entries and a missing path", listed, stat("missing"), inputProofPredicateConflict},
    {"entries and a text", listed, text("one"), inputProofPredicateConflict},

    // Answers that hold together.
    {name: "a directory is no file", first: file(false), second: directory(true)},
    {name: "a file is no directory", first: file(true), second: directory(false)},
    {name: "a missing path is neither", first: file(false), second: directory(false)},
    {name: "a directory kind and no file", first: stat("directory"), second: file(false)},
    {name: "a directory kind and a directory", first: stat("directory"), second: directory(true)},
    {name: "a file kind and a file", first: stat("file"), second: file(true)},
    {name: "a file kind and no directory", first: stat("file"), second: directory(false)},
    {name: "a missing path and no file", first: stat("missing"), second: file(false)},
    {name: "a missing path and no directory", first: stat("missing"), second: directory(false)},
    {name: "a text and a file", first: text("one"), second: file(true)},
    {name: "a text and no directory", first: text("one"), second: directory(false)},
    {name: "a text and a file kind", first: text("one"), second: stat("file")},
    {name: "a failed read and a directory", first: unread, second: directory(true)},
    {name: "entries and a directory", first: listed, second: directory(true)},
    {name: "a linked entry and a directory", first: linked(a), second: directory(true)},
    {name: "no linked entry and a directory", first: linked([]string{}), second: directory(true)},
    {name: "entries and a directory kind", first: listed, second: stat("directory")},
    {name: "entries and no file", first: listed, second: file(false)},
    {name: "entries and a failed read", first: listed, second: unread},
    {name: "an empty listing and no directory", first: empty, second: directory(false)},
    {name: "an empty listing and a missing path", first: empty, second: stat("missing")},
    {name: "a physical path and a file", first: realpath("/one"), second: file(true)},
  } {
    for _, order := range [][2]answer{{row.first, row.second}, {row.second, row.first}} {
      single := newInputObservationFS(osvfs.FS())
      merged, other := newInputObservationFS(osvfs.FS()), newInputObservationFS(osvfs.FS())
      single.observe(path, observedInput{proof: order[0]})
      single.observe(path, observedInput{proof: order[1]})
      merged.observe(path, observedInput{proof: order[0]})
      other.observe(path, observedInput{proof: order[1]})
      merged.mergeFrom(other)
      for _, ledger := range []*inputObservationFS{single, merged} {
        for _, moment := range []string{"at once", "after both answers came again"} {
          proof, failure := ledger.predicateProof(path)
          if failure != row.want {
            t.Errorf("%s: %s the path is refused for %q, want %q", row.name, moment, failure, row.want)
          }
          // Two answers that hold together both stand in the proof.
          for _, given := range order {
            answered, published := reflect.ValueOf(given), reflect.ValueOf(proof)
            for index := range answered.NumField() {
              if row.want == "" && !answered.Field(index).IsZero() && !reflect.DeepEqual(answered.Field(index).Interface(), published.Field(index).Interface()) {
                t.Errorf("%s: %s the proof lost %s", row.name, moment, answered.Type().Field(index).Name)
              }
            }
          }
          ledger.observe(path, observedInput{proof: order[0]})
          ledger.observe(path, observedInput{proof: order[1]})
        }
      }
      // A ledger that takes in a refused path refuses it as well.
      last := newInputObservationFS(osvfs.FS())
      last.observe(path, observedInput{proof: order[0]})
      last.mergeFrom(single)
      if _, failure := last.predicateProof(path); failure != row.want {
        t.Errorf("%s: a further ledger refuses the path for %q, want %q", row.name, failure, row.want)
      }
    }
  }
}
