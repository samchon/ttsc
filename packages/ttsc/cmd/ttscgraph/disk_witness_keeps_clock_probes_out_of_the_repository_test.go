package main

import (
  "os"
  "os/exec"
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
//  2. Begin one request in a child process whose TEMP is that tmp directory, and
//     require the directory to stay empty.
//  3. Begin one in a child whose TEMP lies outside the repository, and require
//     the clock directory there.
//
// @evidence contracts/testing.md#behavioral-verification A child process runs the real witness's begin, which mints its references through the filesystem, and the test reads the resulting directories.
// @evidence contracts/testing.md#independent-expectations The repository marker and the two TEMP placements of the fixture decide each expected listing, without consulting the selector under test.
// @evidence contracts/testing.md#distinguishing-cases A TEMP inside the repository but outside the root, which the previous root-only check accepted, contrasts with an external TEMP that must still serve as the clock parent.
// @evidence contracts/testing.md#execution-ownership The test binary re-executes itself for this one test with TEMP given to the child as an input, so the test process's own environment is untouched.
func TestDiskWitnessKeepsClockProbesOutOfTheRepository(t *testing.T) {
  if root := os.Getenv("TTSCGRAPH_CLOCK_TEST_ROOT"); root != "" {
    newDiskWitness(root).begin()
    return
  }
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
    command := exec.Command(os.Args[0], "-test.run=^TestDiskWitnessKeepsClockProbesOutOfTheRepository$")
    command.Env = append(os.Environ(),
      "TTSCGRAPH_CLOCK_TEST_ROOT="+root,
      "TMP="+temp, "TEMP="+temp, "TMPDIR="+temp,
    )
    if out, err := command.CombinedOutput(); err != nil {
      t.Fatalf("child request failed: %v: %s", err, out)
    }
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
