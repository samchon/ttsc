package linthost

import (
  "crypto/sha256"
  "path/filepath"
  "strconv"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// TestUnrelatedProgramLookupsShareComparisons verifies that excluding a
// recorded path costs no callback allocation per lookup.
//
//  1. Record one of each lookup and then hundreds more.
//  2. Reject every name, count visits and compare allocation growth.
//  3. Admit one directory and require a single probe for its new answer.
//
// @evidence contracts/testing.md#behavioral-verification The real walk filters five kinds of answers before any comparison and still observes a changed directory.
// @evidence contracts/testing.md#independent-expectations Five records per name determine the exact visit count. The small walk sets the allocation baseline independently of the machine.
// @evidence contracts/testing.md#distinguishing-cases A full negative sweep cannot read the disk. A positive answer has one permitted probe and terminates before document lookups.
// @evidence contracts/testing.md#execution-ownership A sequential Go unit uses only private maps, generated names and a counting filesystem with no backing disk.
func TestUnrelatedProgramLookupsShareComparisons(t *testing.T) {
  observations := newProgramLookups(nil)
  disk := &membershipProbeDisk{linked: true}
  root := memoryProjectRoot(t)
  measure := func(n int) float64 {
    for i := 0; i < n; i++ {
      path := filepath.Join(root, strconv.Itoa(i))
      file := shimtspath.RootedFilePathFromAbsolute(path)
      directory := shimtspath.RootedDirectoryPathFromAbsolute(path)
      observations.files.Store(file, false)
      observations.directories.Store(directory, false)
      observations.documents.Store(file, [sha256.Size]byte{})
      observations.entries.Store(directory, vfs.Entries{})
      observations.realpaths.Store(directory.AsPath(), directory.AsPath())
    }
    return testing.AllocsPerRun(5, func() {
      visited := 0
      moved := observations.moved(disk, func(string) bool {
        visited++
        return false
      })
      if moved || visited != 5*n {
        t.Fatalf("moved=%v, visits=%d, want false and %d", moved, visited, 5*n)
      }
    })
  }
  small, large := measure(1), measure(256)
  if large > small+16 {
    t.Errorf("unrelated lookup allocations grew from %.0f to %.0f", small, large)
  }
  disk.link = shimtspath.RootedDirectoryPathFromAbsolute(filepath.Join(root, "7"))
  observations.files.Delete(shimtspath.RootedFilePathFromAbsolute(filepath.Join(root, "7")))
  if !observations.moved(disk, func(path string) bool { return path == string(disk.link) }) || disk.probes != 1 {
    t.Fatalf("changed directory: %d probes, want one and a change", disk.probes)
  }
}
