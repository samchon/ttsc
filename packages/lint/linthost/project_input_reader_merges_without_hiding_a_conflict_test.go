package linthost

import (
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestProjectInputReaderMergesWithoutHidingAConflict verifies that a check
// publishes the reads of a kept result only while both saw the same inputs.
//
//  1. Record one input in two readers and merge them, once per kind of record.
//  2. Require a complete proof for equal records and a withdrawn one for
//     another digest, another physical path or a reader already withdrawn.
//
// @evidence contracts/testing.md#behavioral-verification Two readers merge as a cycle merges the proof of a kept result.
// @evidence contracts/testing.md#independent-expectations A row changes one property of one record by hand.
// @evidence contracts/testing.md#distinguishing-cases File bytes, directory listings and link entries each differ by digest and by physical path, and equal records in separate allocations do not conflict.
// @evidence contracts/testing.md#execution-ownership Records are authored in memory, and no input is read.
func TestProjectInputReaderMergesWithoutHidingAConflict(t *testing.T) {
  input := filepath.Join(t.TempDir(), "input")
  records := map[string]func(r *projectInputReader, digest, physical string){
    "file": func(r *projectInputReader, digest, physical string) { r.record(input, &digest, &physical) },
    "directory": func(r *projectInputReader, digest, physical string) {
      r.directoryInputs[input] = nativeInputPredicate{Digest: digest, Realpath: &physical}
    },
    "link": func(r *projectInputReader, digest, physical string) {
      r.nativeInputs[input] = nativeInputPredicate{Digest: digest, Realpath: &physical}
    },
  }
  reader := func() *projectInputReader { return newProjectInputReader(newInputObservationFS(osvfs.FS())) }
  for kind, record := range records {
    for _, row := range []struct {
      name, digest, physical string
      withdrawn, conflict    bool
    }{
      {name: "the same input", digest: "one", physical: "/one"},
      {name: "other content", digest: "two", physical: "/one", conflict: true},
      {name: "another physical path", digest: "one", physical: "/two", conflict: true},
      {name: "a withdrawn proof", digest: "one", physical: "/one", withdrawn: true, conflict: true},
    } {
      into, from := reader(), reader()
      record(into, "one", "/one")
      record(from, row.digest, row.physical)
      if row.withdrawn {
        from.Unavailable()
      }
      into.mergeFrom(from)
      if into.incomplete != row.conflict {
        t.Errorf("%s of a %s: withdrawn = %t, want %t", row.name, kind, into.incomplete, row.conflict)
      }
    }
    into, from := reader(), reader()
    record(from, "one", "/one")
    into.mergeFrom(from)
    into.mergeFrom(nil)
    if into.incomplete || len(into.inputs)+len(into.directoryInputs)+len(into.nativeInputs) != 1 {
      t.Errorf("a new %s: withdrawn = %t with %d records, want one", kind, into.incomplete, len(into.inputs)+len(into.directoryInputs)+len(into.nativeInputs))
    }
  }
}
