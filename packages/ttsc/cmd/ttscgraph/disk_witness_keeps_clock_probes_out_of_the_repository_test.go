package main

import (
  "maps"
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"
)

// TestDiskWitnessKeepsClockProbesOutOfTheRepository verifies that a session's
// clock references never land in the user's repository, because a TEMP that
// points into the repository but outside the graph root made every request
// create a clock directory and probe files among the repository's untracked
// files (samchon/ttsc#1888).
//
//  1. Author a repository with a package root and a tmp directory beside it.
//  2. Begin one request of a session whose TEMP is that tmp directory, and
//     require the directory to stay empty.
//     Begin one of another session whose TEMP lies outside the repository, and
//     require the clock directory there.
//  3. Begin two requests with TEMP on the project's device and on another one,
//     the clock turned back between them. Only the second needs the installation.
//  4. Offer a clock directory everybody can write to, and one that is a link.
//
// @evidence contracts/testing.md#behavioral-verification The real witness's begin mints its references through the filesystem, and the test reads the resulting directories.
// @evidence contracts/testing.md#independent-expectations The repository marker and the two TEMP placements of the fixture decide each expected listing, without consulting the selector under test.
// @evidence contracts/testing.md#distinguishing-cases A TEMP inside the repository but outside the root, which the previous root-only check accepted, contrasts with an external TEMP that must still serve as the clock parent.
// @evidence contracts/testing.md#execution-ownership The test runs in process and starts nothing. Each session is given its TEMP, so the environment of the test process stays untouched.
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
    witness := newDiskWitness(root)
    witness.temporary = temp
    witness.begin()
  }

  begin(inside)
  if entries, err := os.ReadDir(inside); err != nil || len(entries) != 0 {
    t.Fatalf("a TEMP inside the repository received %v (%v)", entries, err)
  }

  begin(outside)
  if entry, err := os.Stat(filepath.Join(outside, "ttsc-clock-references"+clockOwnerSuffix())); err != nil || !entry.IsDir() {
    t.Fatalf("an external TEMP did not hold the clock directory: %v", err)
  }

  // The installation serves only a project on another device than TEMP, and
  // each request reads the clock again, even one that was turned back.
  modules := filepath.Join(repository, "node_modules")
  if err := os.Mkdir(modules, 0o755); err != nil {
    t.Fatal(err)
  }
  witness := newDiskWitness(root)
  witness.temporary = outside
  for _, request := range []struct {
    temporaryDevice uint64
    clock           int64
    want            map[uint64]int64
  }{
    {1, 50, map[uint64]int64{1: 50}},
    {2, 40, map[uint64]int64{1: 40, 2: 40}},
  } {
    witness.metadata = func(path string) diskMetadata {
      metadata := diskMetadata{status: diskFile, device: 1, modified: request.clock, changed: request.clock}
      if strings.HasPrefix(path, outside) {
        metadata.device = request.temporaryDevice
      }
      return metadata
    }
    witness.begin()
    if !maps.Equal(witness.references, request.want) {
      t.Errorf("TEMP on device %d gave the references %v, want %v", request.temporaryDevice, witness.references, request.want)
    }
    if _, err := os.Stat(filepath.Join(modules, ".cache")); (err == nil) != (request.temporaryDevice == 2) {
      t.Errorf("TEMP on device %d and the installation's cache: %v", request.temporaryDevice, err)
    }
  }

  // Another user could have placed the directory, or can write to it.
  name := "ttsc-clock-references" + clockOwnerSuffix()
  if runtime.GOOS != "windows" {
    open := filepath.Join(base, "open")
    if err := os.MkdirAll(filepath.Join(open, name), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.Chmod(filepath.Join(open, name), 0o777); err != nil {
      t.Fatal(err)
    }
    if directory := temporaryClockDirectory(open); directory != "" {
      t.Errorf("a directory everybody can write to was trusted: %s", directory)
    }
  }
  linked := filepath.Join(base, "linked")
  if err := os.Mkdir(linked, 0o755); err != nil {
    t.Fatal(err)
  }
  createAuxiliaryDirectoryLink(t, outside, filepath.Join(linked, name))
  if directory := temporaryClockDirectory(linked); directory != "" {
    t.Errorf("a link was trusted as the clock directory: %s", directory)
  }
}
