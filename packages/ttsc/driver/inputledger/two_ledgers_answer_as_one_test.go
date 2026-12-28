package inputledger

import (
  "os"
  "path/filepath"
  "slices"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestTwoLedgersAnswerAsOne verifies the joint reading of the ledgers of a
// Program that keeps the reads of its sources apart (samchon/ttsc#3506).
//
// A reader that sees only one of them proves a file without its text, and one
// that sees a shared path twice counts it twice.
//
//  1. Find a file through the first ledger and read it, and a missing one,
//     through the second. Require each path once, with the answers of both.
//  2. Give one ledger alone, first and second, and the same one twice.
//  3. End a visit early, and require both ledgers to answer again.
//  4. Read the file once more after a change, through the first ledger. Require
//     the shared path to have no proof and the others to keep theirs.
//
// @evidence contracts/testing.md#behavioral-verification Two ledgers over one folder are asked like a compiler asks them, and the joint functions are read.
// @evidence contracts/testing.md#independent-expectations The test asks each question itself, so it knows which ledger holds which answer and in which order.
// @evidence contracts/testing.md#distinguishing-cases The shared path has one answer in each ledger, the missing one is held by the second alone, and an unasked one by none. A lock that is kept ends the test in its time limit.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary folder. It starts no process.
func TestTwoLedgersAnswerAsOne(t *testing.T) {
  root := t.TempDir()
  path := func(name string) string { return filepath.Join(root, name) }
  file := func(name string) tspath.RootedFilePath { return tspath.RootedFilePathFromAbsolute(path(name)) }
  if err := os.WriteFile(path("a.ts"), []byte("a"), 0o644); err != nil {
    t.Fatal(err)
  }
  first, second := New(osvfs.FS()), New(osvfs.FS())
  first.FileExists(file("a.ts"))
  second.ReadFile(file("a.ts"))
  second.ReadFile(file("missing.ts"))

  type step struct {
    path, before string
    read         bool
  }
  visit := func(first, second *Ledger) (steps []step) {
    for held, before := range Answers(first, second) {
      steps = append(steps, step{held.Path, before.Path, held.Observation.ReadFile != nil})
    }
    return steps
  }
  own := []step{{path("a.ts"), "", false}}
  other := []step{{path("a.ts"), "", true}, {path("missing.ts"), "", true}}
  for _, row := range []struct {
    name          string
    first, second *Ledger
    want          []step
  }{
    {"both", first, second, []step{own[0], {path("a.ts"), path("a.ts"), true}, other[1]}},
    {"the first alone", first, nil, own},
    {"the second alone", nil, second, other},
    {"one ledger twice", first, first, own},
    {"no ledger", nil, nil, nil},
  } {
    if got := visit(row.first, row.second); !slices.Equal(got, row.want) {
      t.Errorf("%s: visited %+v, want %+v", row.name, got, row.want)
    }
  }

  observations, proven := Observations(first, second)
  shared := observations[path("a.ts")]
  if !proven || len(observations) != 2 || shared.FileExists == nil || shared.ReadFile == nil || !shared.ReadFile.OK {
    t.Errorf("both prove %+v, %v", observations, proven)
  }
  if absent := observations[path("missing.ts")].ReadFile; absent == nil || absent.OK {
    t.Errorf("a failed read is proven by %+v", absent)
  }
  for name, want := range map[string]struct {
    spelling string
    failure  Failure
  }{
    "a.ts":       {path("a.ts"), ""},
    "missing.ts": {path("missing.ts"), ""},
    "never.ts":   {"", FailureUnobserved},
  } {
    spelling, observation, failure := Recall(first, second, path(name))
    if spelling != want.spelling || failure != want.failure || !observation.Equal(observations[path(name)]) {
      t.Errorf("%s is recalled as %q, %+v, %q", name, spelling, observation, failure)
    }
  }

  for range Answers(first, second) {
    break
  }
  if err := os.WriteFile(path("a.ts"), []byte("b"), 0o644); err != nil {
    t.Fatal(err)
  }
  first.ReadFile(file("a.ts"))
  observations, proven = Observations(first, second)
  if _, found := observations[path("a.ts")]; proven || found || len(observations) != 1 {
    t.Errorf("a file with two texts leaves %+v, %v", observations, proven)
  }
  if spelling, _, failure := Recall(first, second, path("a.ts")); spelling != path("a.ts") || failure != FailureContentChanged {
    t.Errorf("a file with two texts is recalled as %q, %q", spelling, failure)
  }
}
