package driver

import (
  "path/filepath"
  "reflect"
  "slices"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestLinkedChecksAndReferencesJoinTheInputsOfAGraph verifies which inputs a
// graph lists beside those of the compiler, and with which proof.
//
// A check that answers for a file which the compiler refused would certify
// output of two disk states, and a repeated input that loses a fact is asked
// about less than the compiler asked.
//
//  1. Attach the answers and refusals of linked checks to a graph's own proof.
//  2. Join repeated resolution inputs and list a path reference's candidates.
//
// @evidence contracts/testing.md#behavioral-verification Calls the owners of the check proofs and of the resolution inputs with literal answers.
// @evidence contracts/testing.md#independent-expectations The authored answers of each path state its proof or its failure, and the extensions state the candidates.
// @evidence contracts/testing.md#distinguishing-cases Agreeing, contradicting and refused reports stand beside a path that the compiler refused itself and one that no check named.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over values; it opens no file and starts no process.
func TestLinkedChecksAndReferencesJoinTheInputsOfAGraph(t *testing.T) {
  root := t.TempDir()
  yes, no := true, false
  exists, gone := TransformInputObservation{FileExists: &yes}, TransformInputObservation{FileExists: &no}
  text := TransformInputObservation{ReadFile: &TransformInputReadObservation{OK: true, Hash: "a"}}
  checks := &Program{}
  for _, report := range []struct {
    file     string
    observed TransformInputObservation
  }{
    {"agreed.ts", exists}, {"agreed.ts", text},
    {"moved.ts", exists}, {"moved.ts", gone}, {"moved.ts", exists},
    // The compiler already contradicted itself about this file.
    {"own-failure.ts", exists},
  } {
    checks.addLinkedCheckInputProof(LinkedCheckInputProof{Observations: map[string]TransformInputObservation{
      filepath.Join(root, report.file): report.observed,
    }})
  }
  for _, reason := range []string{"first", "second"} {
    checks.addLinkedCheckInputProof(LinkedCheckInputProof{Failures: map[string]string{filepath.Join(root, "refused.ts"): reason}})
  }
  graph := &TransformGraph{
    InputObservations:  map[string]TransformInputObservation{"agreed.ts": exists, "own.ts": exists},
    InputProofFailures: map[string]string{"own-failure.ts": "own"},
  }
  graph.attachLinkedCheckProof(checks.linkedCheckInputProof, root)
  slices.Sort(graph.ResolutionInputs)
  if want := []string{"agreed.ts", "moved.ts", "own-failure.ts", "refused.ts"}; !slices.Equal(slices.Compact(graph.ResolutionInputs), want) {
    t.Errorf("inputs of the checks %v, want %v", graph.ResolutionInputs, want)
  }
  if want := map[string]string{
    "moved.ts": string(inputledger.FailureFileExistsChanged), "own-failure.ts": "own", "refused.ts": "first",
  }; !reflect.DeepEqual(graph.InputProofFailures, want) {
    t.Errorf("failures of the checks %v, want %v", graph.InputProofFailures, want)
  }
  if got, answered := graph.InputObservations["own-failure.ts"]; answered {
    t.Errorf("a check answered for a file the compiler refused: %+v", got)
  }
  both := TransformInputObservation{FileExists: exists.FileExists, ReadFile: text.ReadFile}
  if got := graph.InputObservations["agreed.ts"]; !got.Equal(both) {
    t.Errorf("answers of the compiler and the checks were not joined: %+v", got)
  }
  if got := graph.InputObservations["own.ts"]; !got.Equal(exists) {
    t.Errorf("an answer of the compiler alone changed: %+v", got)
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
