package linthost

import (
  "path/filepath"
  "slices"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestInputObservationsShareAReadWithItsAlias verifies when a path may use the
// text that was read under its physical path.
//
//  1. Find a linked file by its alias and read it by its physical path.
//  2. Require the text for the alias only while both name one readable file.
//  3. Read through the alias and ask for the physical path.
//
// @evidence contracts/testing.md#behavioral-verification The ledger answers for the alias and for the physical path.
// @evidence contracts/testing.md#independent-expectations One physical file has one text, so the authored read holds for both of its names and for no other file.
// @evidence contracts/testing.md#distinguishing-cases Another physical path, a contradicted text and a failed read each keep the text from the alias.
// @evidence contracts/testing.md#execution-ownership Answers are authored in memory, and no input is read.
func TestInputObservationsShareAReadWithItsAlias(t *testing.T) {
  root := t.TempDir()
  alias, target, other := filepath.Join(root, "alias"), filepath.Join(root, "target"), filepath.Join(root, "other")
  read := func(ok bool, hash, physical string) observedInput {
    return observedInput{proof: transformInputObservation{
      ReadFile: &transformInputReadObservation{OK: ok, Hash: hash},
      Realpath: realpathObservation(physical),
    }}
  }
  for _, row := range []struct {
    name  string
    reads []observedInput
    want  string
  }{
    {"one file", []observedInput{read(true, "one", target)}, "one"},
    {"a target that moved on", []observedInput{read(true, "one", other)}, ""},
    {"a contradicted text", []observedInput{read(true, "one", target), read(true, "two", target)}, ""},
    {"a failed read", []observedInput{read(false, "", target)}, ""},
    {"no read", nil, ""},
  } {
    ledger := newInputObservationFS(osvfs.FS())
    ledger.observe(alias, observedInput{proof: transformInputObservation{FileExists: boolPointer(true), Realpath: realpathObservation(target)}})
    for _, answer := range row.reads {
      ledger.observe(target, answer)
    }
    proof, failure := ledger.predicateProof(alias)
    got := ""
    if proof.ReadFile != nil {
      got = proof.ReadFile.Hash
    }
    if failure != "" || got != row.want || (proof.ReadFile != nil) != (row.want != "") {
      t.Errorf("%s: the alias has the text %q (%q), want %q", row.name, got, failure, row.want)
    }
  }

  ledger := newInputObservationFS(osvfs.FS())
  ledger.observe(alias, read(true, "one", target))
  proof, failure := ledger.predicateProof(target)
  if failure != "" || proof.ReadFile == nil || proof.ReadFile.Hash != "one" {
    t.Errorf("the physical path of a read has the proof %+v (%q)", proof, failure)
  }
  if paths := ledger.observedPaths(); !slices.Equal(paths, []string{alias}) {
    t.Errorf("a read through the alias asked about %q", paths)
  }
}
