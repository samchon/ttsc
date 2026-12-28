package inputledger

import (
  "path/filepath"
  "slices"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestAnAnswerFromElsewhereJoinsTheLedger verifies that an answer which the
// caller got itself is kept as one that the ledger gave to a compiler.
//
// The rule reader of the lint plugin asks the system itself for the kind and the
// physical path of an input. An answer beside the ledger would leave its proof
// without that input, and hide a contradiction with what the compiler was told.
//
//  1. Hand over a text that was read through a link, two answers with no, and an
//     answer about a path that is not absolute.
//  2. Require the names in their order, the text of the target, and which kind
//     each no was about.
//  3. Hand over another kind for one path, and require its contradiction.
//
// @evidence contracts/testing.md#behavioral-verification The answers go in through the exported method and come out through the readers of a proof.
// @evidence contracts/testing.md#independent-expectations Every answer and digest is authored. None of the paths exists, so the disk can supply nothing.
// @evidence contracts/testing.md#distinguishing-cases A link differs from its target, which nobody asked about by name; a missing file from a missing folder; a repeated kind from another one.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over paths alone. It reads no file.
func TestAnAnswerFromElsewhereJoinsTheLedger(t *testing.T) {
  root := t.TempDir()
  link, target := filepath.Join(root, "link.ts"), filepath.Join(root, "target.ts")
  file, folder := filepath.Join(root, "absent.ts"), filepath.Join(root, "absent")
  no, kind, other := false, "missing", "file"

  ledger := New(osvfs.FS())
  ledger.Observe(link, Observation{ReadFile: &Read{OK: true, Hash: "text"}, Realpath: &Realpath{OK: true, Path: target}})
  ledger.Observe(file, Observation{FileExists: &no})
  ledger.Observe(folder, Observation{DirectoryExists: &no, Stat: &kind})
  ledger.Observe("absent.ts", Observation{FileExists: &no})

  if paths := ledger.Paths(); !slices.Equal(paths, []string{link, file, folder}) {
    t.Errorf("the ledger was asked about %q", paths)
  }
  if proof, failure := ledger.Prove(target); failure != "" || proof.ReadFile == nil || proof.ReadFile.Hash != "text" {
    t.Errorf("the target of a link is proven by %+v, %q", proof, failure)
  }
  for held := range Answers(ledger, nil) {
    if held.NoFile != (held.Path == file) || held.NoDirectory != (held.Path == folder) {
      t.Errorf("%q is no file: %v, and no directory: %v", held.Path, held.NoFile, held.NoDirectory)
    }
  }

  ledger.Observe(folder, Observation{Stat: &kind})
  if _, failure := ledger.Prove(folder); failure != "" {
    t.Errorf("a repeated answer has the failure %q", failure)
  }
  ledger.Observe(folder, Observation{Stat: &other})
  if _, failure := ledger.Prove(folder); failure != FailureStatChanged {
    t.Errorf("another kind has the failure %q, want %q", failure, FailureStatChanged)
  }
}
