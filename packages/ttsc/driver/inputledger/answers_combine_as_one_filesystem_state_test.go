package inputledger

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestAnswersCombineAsOneFilesystemState verifies answers recorded about one
// path are kept together exactly when one filesystem state can give all of
// them.
//
// A contradiction that is accepted proves output built from two disk states,
// and a compatible pair that is refused withdraws a proof on every load.
//
//  1. Combine every pair of answers in both orders and compare with the states
//     that can give each answer.
//  2. Combine rule witnesses that agree, differ in one field or name another
//     physical file.
//
// @evidence contracts/testing.md#behavioral-verification Calls Observation.Merge with literal answers and asserts its results in both orders.
// @evidence contracts/testing.md#independent-expectations Each answer lists the states that can give it: a file, a directory or nothing. A pair must combine exactly when the lists share a state.
// @evidence contracts/testing.md#distinguishing-cases Every pair of different predicates is tried, so a single wrong branch of the compatibility rule fails one named pair.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over values; it opens no file and starts no process.
func TestAnswersCombineAsOneFilesystemState(t *testing.T) {
  type answer struct {
    name        string
    kind        string
    observation Observation
    states      []string
  }
  entries := func(files ...string) *Entries { return &Entries{Directories: []string{}, Files: files} }
  folder := &Entries{Directories: []string{"a"}, Files: []string{}}
  yes, no := true, false
  file, directory, missing, socket := "file", "directory", "missing", "socket"
  answers := []answer{
    {"a file exists", "file", Observation{FileExists: &yes}, []string{"file"}},
    {"no file exists", "file", Observation{FileExists: &no}, []string{"directory", "missing"}},
    {"a directory exists", "directory", Observation{DirectoryExists: &yes}, []string{"directory"}},
    {"no directory exists", "directory", Observation{DirectoryExists: &no}, []string{"file", "missing"}},
    {"stat file", "stat", Observation{Stat: &file}, []string{"file"}},
    {"stat directory", "stat", Observation{Stat: &directory}, []string{"directory"}},
    {"stat missing", "stat", Observation{Stat: &missing}, []string{"missing"}},
    {"stat of an unknown kind", "stat", Observation{Stat: &socket}, nil},
    {"text", "read", Observation{ReadFile: &Read{OK: true, Hash: "a"}}, []string{"file"}},
    {"no text", "read", Observation{ReadFile: &Read{}}, []string{"file", "directory", "missing"}},
    {"members", "entries", Observation{AccessibleEntries: entries("a.ts")}, []string{"directory"}},
    {"a member directory", "entries", Observation{AccessibleEntries: folder}, []string{"directory"}},
    {"a linked member", "entries", Observation{AccessibleEntries: folder, DirectoryLinks: []string{"a"}}, []string{"directory"}},
    {"no members", "entries", Observation{AccessibleEntries: entries()}, []string{"file", "directory", "missing"}},
  }
  for _, left := range answers {
    for _, right := range answers {
      if left.kind == right.kind {
        continue
      }
      possible := slices.ContainsFunc(left.states, func(state string) bool { return slices.Contains(right.states, state) })
      merged, failure := left.observation.Merge(right.observation)
      if possible != (failure == "") || !possible && failure != FailurePredicateConflict {
        t.Errorf("%s, then %s: failure %q, want possible=%v", left.name, right.name, failure, possible)
        continue
      }
      if !possible {
        continue
      }
      if reversed, _ := right.observation.Merge(left.observation); !merged.Equal(reversed) {
        t.Errorf("%s and %s depend on their order: %+v, %+v", left.name, right.name, merged, reversed)
      }
      for _, part := range []answer{left, right} {
        if again, failure := merged.Merge(part.observation); failure != "" || !again.Equal(merged) {
          t.Errorf("%s and %s lost %s", left.name, right.name, part.name)
        }
      }
      if merged.Equal(left.observation) || merged.Equal(right.observation) {
        t.Errorf("%s and %s kept only one answer", left.name, right.name)
      }
    }
  }

  root := t.TempDir()
  here, there := filepath.Join(root, "here"), filepath.Join(root, "there")
  witness := NativePredicate{Version: 1, Kind: "file", Digest: "a", IdentityStable: true, Realpath: &here, Scope: "one"}
  vary := func(change func(*NativePredicate)) NativePredicate {
    changed := witness
    change(&changed)
    return changed
  }
  for _, pair := range []struct {
    name    string
    next    NativePredicate
    kept    int
    failure Failure
  }{
    {"the same witness", witness, 1, ""},
    {"another scope", vary(func(next *NativePredicate) { next.Scope = "two" }), 2, ""},
    {"another kind", vary(func(next *NativePredicate) { next.Kind, next.Digest = "directory", "b" }), 2, ""},
    {"another digest", vary(func(next *NativePredicate) { next.Digest = "b" }), 0, FailurePredicateConflict},
    {"another version", vary(func(next *NativePredicate) { next.Version = 2 }), 0, FailurePredicateConflict},
    {"another stability", vary(func(next *NativePredicate) { next.IdentityStable = false }), 0, FailurePredicateConflict},
    {"another physical file", vary(func(next *NativePredicate) { next.Realpath = &there }), 0, FailurePredicateConflict},
    {"no physical file", vary(func(next *NativePredicate) { next.Realpath = nil }), 0, FailurePredicateConflict},
  } {
    merged, failure := Observation{NativePredicates: []NativePredicate{witness}}.Merge(Observation{NativePredicates: []NativePredicate{pair.next}})
    if failure != pair.failure || failure == "" && len(merged.NativePredicates) != pair.kept {
      t.Errorf("%s: kept %d, failure %q", pair.name, len(merged.NativePredicates), failure)
    }
  }
  unstable := vary(func(next *NativePredicate) { next.IdentityStable = false })
  for _, identity := range []struct {
    witness  NativePredicate
    realpath string
    failure  Failure
  }{
    {witness, here, ""}, {witness, there, FailureRealpathChanged}, {unstable, there, ""},
  } {
    _, failure := Observation{Realpath: &Realpath{OK: true, Path: identity.realpath}}.Merge(Observation{NativePredicates: []NativePredicate{identity.witness}})
    if failure != identity.failure {
      t.Errorf("witness of %s beside the compiler's %s: %q, want %q", *identity.witness.Realpath, identity.realpath, failure, identity.failure)
    }
  }
}
