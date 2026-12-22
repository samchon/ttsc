package driver

import (
  "path/filepath"
  "reflect"
  "slices"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestInputPredicatesCombineAsOneFilesystemState verifies answers recorded
// about one path are kept together exactly when one filesystem state can give
// all of them, and are projected to the proof that state supports.
//
// A contradiction that is accepted proves output built from two disk states,
// and a compatible pair that is refused withdraws a proof on every load.
//
//  1. Combine every pair of answers in both orders and compare with the states
//     that can give each answer.
//  2. Combine rule witnesses that agree, differ in one field or name another
//     physical file.
//  3. Project each combination to its hash and physical path or its failure.
//  4. Join repeated resolution inputs and list a path reference's candidates.
//
// @evidence contracts/testing.md#behavioral-verification Calls the merge, projection and resolution-input helpers with literal answers and asserts their results in both orders.
// @evidence contracts/testing.md#independent-expectations Each answer lists the states that can give it: a file, a directory or nothing. A pair must combine exactly when the lists share a state.
// @evidence contracts/testing.md#distinguishing-cases Every pair of different predicates is tried, so a single wrong branch of the compatibility rule fails one named pair.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over values; it opens no file and starts no process.
func TestInputPredicatesCombineAsOneFilesystemState(t *testing.T) {
  type answer struct {
    name   string
    kind   string
    proof  TransformInputObservation
    states []string
  }
  read := func(ok bool, hash string) *TransformInputReadObservation {
    return &TransformInputReadObservation{OK: ok, Hash: hash}
  }
  entries := func(files ...string) *TransformInputEntriesObservation {
    return &TransformInputEntriesObservation{Directories: []string{}, Files: files}
  }
  answers := []answer{
    {"a file exists", "file", TransformInputObservation{FileExists: boolPointer(true)}, []string{"file"}},
    {"no file exists", "file", TransformInputObservation{FileExists: boolPointer(false)}, []string{"directory", "missing"}},
    {"a directory exists", "directory", TransformInputObservation{DirectoryExists: boolPointer(true)}, []string{"directory"}},
    {"no directory exists", "directory", TransformInputObservation{DirectoryExists: boolPointer(false)}, []string{"file", "missing"}},
    {"stat file", "stat", TransformInputObservation{Stat: stringPointer("file")}, []string{"file"}},
    {"stat directory", "stat", TransformInputObservation{Stat: stringPointer("directory")}, []string{"directory"}},
    {"stat missing", "stat", TransformInputObservation{Stat: stringPointer("missing")}, []string{"missing"}},
    {"stat of an unknown kind", "stat", TransformInputObservation{Stat: stringPointer("socket")}, nil},
    {"text", "read", TransformInputObservation{ReadFile: read(true, "a")}, []string{"file"}},
    {"no text", "read", TransformInputObservation{ReadFile: read(false, "")}, []string{"file", "directory", "missing"}},
    {"members", "entries", TransformInputObservation{AccessibleEntries: entries("a.ts")}, []string{"directory"}},
    {"no members", "entries", TransformInputObservation{AccessibleEntries: entries()}, []string{"file", "directory", "missing"}},
  }
  for _, left := range answers {
    for _, right := range answers {
      if left.kind == right.kind {
        continue
      }
      possible := slices.ContainsFunc(left.states, func(state string) bool { return slices.Contains(right.states, state) })
      merged, failure := mergeInputObservation(left.proof, right.proof)
      if possible != (failure == "") || !possible && failure != inputProofPredicateConflict {
        t.Errorf("%s, then %s: failure %q, want possible=%v", left.name, right.name, failure, possible)
        continue
      }
      if !possible {
        continue
      }
      if reversed, _ := mergeInputObservation(right.proof, left.proof); !merged.Equal(reversed) {
        t.Errorf("%s and %s depend on their order: %+v, %+v", left.name, right.name, merged, reversed)
      }
      for _, part := range []answer{left, right} {
        if again, failure := mergeInputObservation(merged, part.proof); failure != "" || !again.Equal(merged) {
          t.Errorf("%s and %s lost %s", left.name, right.name, part.name)
        }
      }
      if merged.Equal(left.proof) || merged.Equal(right.proof) {
        t.Errorf("%s and %s kept only one answer", left.name, right.name)
      }
    }
  }

  here, there := filepath.Join(t.TempDir(), "here"), filepath.Join(t.TempDir(), "there")
  witness := NativeInputPredicate{Version: 1, Kind: "file", Digest: "a", IdentityStable: true, Realpath: &here, Scope: "one"}
  vary := func(change func(*NativeInputPredicate)) NativeInputPredicate {
    changed := witness
    change(&changed)
    return changed
  }
  for _, pair := range []struct {
    name    string
    next    NativeInputPredicate
    kept    int
    failure inputProofFailure
  }{
    {"the same witness", witness, 1, ""},
    {"another scope", vary(func(next *NativeInputPredicate) { next.Scope = "two" }), 2, ""},
    {"another kind", vary(func(next *NativeInputPredicate) { next.Kind, next.Digest = "directory", "b" }), 2, ""},
    {"another digest", vary(func(next *NativeInputPredicate) { next.Digest = "b" }), 0, inputProofPredicateConflict},
    {"another version", vary(func(next *NativeInputPredicate) { next.Version = 2 }), 0, inputProofPredicateConflict},
    {"another stability", vary(func(next *NativeInputPredicate) { next.IdentityStable = false }), 0, inputProofPredicateConflict},
    {"another physical file", vary(func(next *NativeInputPredicate) { next.Realpath = &there }), 0, inputProofPredicateConflict},
    {"no physical file", vary(func(next *NativeInputPredicate) { next.Realpath = nil }), 0, inputProofPredicateConflict},
  } {
    merged, failure := mergeInputObservation(
      TransformInputObservation{NativePredicates: []NativeInputPredicate{witness}},
      TransformInputObservation{NativePredicates: []NativeInputPredicate{pair.next}},
    )
    if failure != pair.failure || failure == "" && len(merged.NativePredicates) != pair.kept {
      t.Errorf("%s: kept %d, failure %q", pair.name, len(merged.NativePredicates), failure)
    }
  }
  unstable := vary(func(next *NativeInputPredicate) { next.IdentityStable = false })
  for _, identity := range []struct {
    witness  NativeInputPredicate
    realpath string
    failure  inputProofFailure
  }{
    {witness, here, ""}, {witness, there, inputProofRealpathChanged}, {unstable, there, ""},
  } {
    _, failure := mergeInputObservation(
      TransformInputObservation{Realpath: realpathObservation(identity.realpath)},
      TransformInputObservation{NativePredicates: []NativeInputPredicate{identity.witness}},
    )
    if failure != identity.failure {
      t.Errorf("witness of %s beside the compiler's %s: %q, want %q", *identity.witness.Realpath, identity.realpath, failure, identity.failure)
    }
  }

  found, lost := realpathObservation(here), realpathObservation("")
  for _, projection := range []struct {
    name    string
    proof   TransformInputObservation
    hash    string
    failure inputProofFailure
  }{
    {"text", TransformInputObservation{ReadFile: read(true, "a"), Realpath: found}, "a", ""},
    {"text without a physical path", TransformInputObservation{ReadFile: read(true, "a")}, "", inputProofRealpathUnavailable},
    {"text with a lost physical path", TransformInputObservation{ReadFile: read(true, "a"), Realpath: lost}, "", inputProofRealpathUnavailable},
    {"an existing directory", TransformInputObservation{DirectoryExists: boolPointer(true), Realpath: found}, observedDirectoryDigest, ""},
    {"a stat directory", TransformInputObservation{Stat: stringPointer("directory"), Realpath: found}, observedDirectoryDigest, ""},
    {"a directory without a physical path", TransformInputObservation{DirectoryExists: boolPointer(true)}, "", inputProofRealpathUnavailable},
    {"a directory with a lost physical path", TransformInputObservation{Stat: stringPointer("directory"), Realpath: lost}, "", inputProofRealpathUnavailable},
    {"an unread file", TransformInputObservation{FileExists: boolPointer(true), Realpath: found}, "", inputProofContentUnavailable},
    {"an unread stat file", TransformInputObservation{Stat: stringPointer("file"), Realpath: found}, "", inputProofContentUnavailable},
    {"an unreadable file", TransformInputObservation{FileExists: boolPointer(true), ReadFile: read(false, "")}, "", inputProofContentUnavailable},
    {"stat missing", TransformInputObservation{Stat: stringPointer("missing")}, "", ""},
    {"no file", TransformInputObservation{FileExists: boolPointer(false)}, "", ""},
    {"no directory", TransformInputObservation{DirectoryExists: boolPointer(false)}, "", ""},
    {"no text", TransformInputObservation{ReadFile: read(false, "")}, "", ""},
    {"members alone", TransformInputObservation{AccessibleEntries: entries("a.ts")}, "", inputProofUnsupportedInputKind},
  } {
    hash, realpath, failure := legacyProofFromObservation(projection.proof)
    if failure != projection.failure || (hash != nil) != (projection.hash != "") || (realpath != nil) != (hash != nil) {
      t.Errorf("%s: hash=%v realpath=%v failure=%q, want %q", projection.name, hash, realpath, failure, projection.failure)
    } else if hash != nil && (*hash != projection.hash || *realpath != here) {
      t.Errorf("%s: hash=%q realpath=%q", projection.name, *hash, *realpath)
    }
  }

  inputs := compactResolutionInputs([]ProgramResolutionInput{
    {Path: "/b", IdentityOnly: true},
    {Path: " "},
    {Path: "/a", IdentityOnly: true, DirectoryEntries: true},
    {Path: "/b"},
    {Path: "/a", IdentityOnly: true},
  })
  if want := []ProgramResolutionInput{{Path: "/a", IdentityOnly: true, DirectoryEntries: true}, {Path: "/b"}}; !reflect.DeepEqual(inputs, want) {
    t.Errorf("joined inputs %+v, want %+v", inputs, want)
  }
  supported := [][]string{{".ts", ".tsx", ".d.ts"}, {".js", ".jsx"}}
  for _, reference := range []struct {
    name    string
    anyKind bool
    policy  shimtspath.CaseSensitivity
    want    []string
  }{
    {"b", false, shimtspath.CaseSensitive, []string{"/p/src/b.ts", "/p/src/b.tsx", "/p/src/b.d.ts"}},
    {"b", true, shimtspath.CaseSensitive, []string{"/p/src/b"}},
    {"../lib/b.js", false, shimtspath.CaseSensitive, []string{"/p/lib/b.js"}},
    {"/other/b.ts", false, shimtspath.CaseSensitive, []string{"/other/b.ts"}},
    {"b.css", false, shimtspath.CaseSensitive, nil},
    {"b.css", true, shimtspath.CaseSensitive, []string{"/p/src/b.css"}},
    {"b.TS", false, shimtspath.CaseSensitive, nil},
    {"b.TS", false, shimtspath.CaseInsensitive, []string{"/p/src/b.TS"}},
  } {
    if got := pathReferenceCandidates("/p/src/a.ts", reference.name, reference.anyKind, supported, reference.policy); !slices.Equal(got, reference.want) {
      t.Errorf("candidates of %q (any=%v, %v): %v, want %v", reference.name, reference.anyKind, reference.policy, got, reference.want)
    }
  }
}
