package main

import (
  "os"
  "path/filepath"
  "testing"
)

// TestDiskWitnessKeepsClockProbesOutOfTheRepository verifies that a session's
// clock references never land in the user's repository, because a TEMP that
// points into the repository but outside the graph root made every request
// create a clock directory and probe files among the repository's untracked
// files (samchon/ttsc#1888).
//
//  1. Author a repository with a package root and a tmp directory beside it.
//  2. Begin one request of a session while TEMP is that tmp directory, and
//     require the directory to stay empty.
//  3. Begin one of another session while TEMP lies outside the repository, and
//     require the clock directory there.
//
// @evidence contracts/testing.md#behavioral-verification The real witness's begin mints its references through the filesystem, and the test reads the resulting directories.
// @evidence contracts/testing.md#independent-expectations The repository marker and the two TEMP placements of the fixture decide each expected listing, without consulting the selector under test.
// @evidence contracts/testing.md#distinguishing-cases A TEMP inside the repository but outside the root, which the previous root-only check accepted, contrasts with an external TEMP that must still serve as the clock parent.
// @evidence contracts/testing.md#execution-ownership The test runs in process and starts nothing. t.Setenv points TEMP at the fixture and restores it, and each session decides its clock parent once, so each placement has its own.
func TestDiskWitnessKeepsClockProbesOutOfTheRepository(t *testing.T) {
  base, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  repository := filepath.Join(base, "repository")
  root := filepath.Join(repository, "packages", "app")
  inside := filepath.Join(repository, "tmp")
  outside := filepath.Join(base, "outside")
  for _, directory := range []string{filepath.Join(repository, ".git"), root, inside, outside} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  begin := func(temp string) {
    t.Helper()
    for _, name := range []string{"TMP", "TEMP", "TMPDIR"} {
      t.Setenv(name, temp)
    }
    newDiskWitness(root).begin()
  }

  begin(inside)
  if entries, err := os.ReadDir(inside); err != nil || len(entries) != 0 {
    t.Fatalf("a TEMP inside the repository received %v (%v)", entries, err)
  }

  begin(outside)
  if entry, err := os.Stat(filepath.Join(outside, "ttsc-clock-references"+clockOwnerSuffix())); err != nil || !entry.IsDir() {
    t.Fatalf("an external TEMP did not hold the clock directory: %v", err)
  }
}
