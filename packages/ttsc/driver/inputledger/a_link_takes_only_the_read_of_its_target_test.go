package inputledger

import (
  "path/filepath"
  "slices"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestALinkTakesOnlyTheReadOfItsTarget verifies when a path may use the text
// that was read under its physical path.
//
// A text of another file, or one that is refused under its own name, would prove
// the link by bytes that the compiler never got from it.
//
//  1. Find a linked file by its alias and answer reads of its physical path.
//  2. Require the text for the alias only while both name one readable file.
//  3. Read through the alias. Require the text for the physical path, which
//     counts as no question of its own.
//
// @evidence contracts/testing.md#behavioral-verification The ledger takes literal answers and proves the alias and the physical path.
// @evidence contracts/testing.md#independent-expectations One physical file has one text, so the authored read holds for both of its names and for no other file.
// @evidence contracts/testing.md#distinguishing-cases Another physical path, a contradicted text, a failed read and no read each keep the text from the alias.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over literal answers. It reads no file and starts no process.
func TestALinkTakesOnlyTheReadOfItsTarget(t *testing.T) {
  root := t.TempDir()
  alias, target, other := filepath.Join(root, "alias"), filepath.Join(root, "target"), filepath.Join(root, "other")
  read := func(text, physical string) Observation {
    return Observation{ReadFile: &Read{OK: text != "", Hash: text}, Realpath: &Realpath{OK: true, Path: physical}}
  }
  for _, row := range []struct {
    name  string
    reads []Observation
    want  string
  }{
    {"one file", []Observation{read("one", target)}, "one"},
    {"a target that moved on", []Observation{read("one", other)}, ""},
    {"a contradicted text", []Observation{read("one", target), read("two", target)}, ""},
    {"a failed read", []Observation{read("", target)}, ""},
    {"no read", nil, ""},
  } {
    ledger := New(osvfs.FS())
    exists := true
    ledger.Observe(alias, Observation{FileExists: &exists, Realpath: &Realpath{OK: true, Path: target}})
    for _, answer := range row.reads {
      ledger.Observe(target, answer)
    }
    proof, failure := ledger.Prove(alias)
    got := ""
    if proof.ReadFile != nil {
      got = proof.ReadFile.Hash
    }
    if failure != "" || got != row.want || (proof.ReadFile != nil) != (row.want != "") {
      t.Errorf("%s: the alias has the text %q (%q), want %q", row.name, got, failure, row.want)
    }
  }

  ledger := New(osvfs.FS())
  ledger.Observe(alias, read("one", target))
  proof, failure := ledger.Prove(target)
  if failure != "" || proof.ReadFile == nil || proof.ReadFile.Hash != "one" {
    t.Errorf("the physical path of a read has the proof %+v (%q)", proof, failure)
  }
  if paths := ledger.Paths(); !slices.Equal(paths, []string{alias}) {
    t.Errorf("a read through the alias asked about %q", paths)
  }
}
