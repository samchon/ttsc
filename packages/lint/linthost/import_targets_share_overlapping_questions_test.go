package linthost

import (
  "path/filepath"
  "sync/atomic"
  "testing"
  "testing/synctest"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestImportTargetsShareOverlappingQuestions verifies that concurrent import
// walks share the actual directory read and target probe (#3236).
//
//  1. Hold the first physical path query of each of two directories.
//  2. Ask repeatedly for a present file and an unusual absent name in each.
//  3. Release the reads and compare filesystem work with one serial walk.
//
// @evidence contracts/testing.md#behavioral-verification Real target searches overlap inside the check's directory reader. The gate counts calls before a result could be cached.
// @evidence contracts/testing.md#independent-expectations Two directory owners must enter independently. Each listing samples the physical path twice. Duplicate questions require no extra stat calls.
// @evidence contracts/testing.md#distinguishing-cases Serializing every key blocks a directory. Sharing only the winner repeats the reads. A missing name containing a tilde forces a target probe beyond the listing.
// @evidence contracts/testing.md#execution-ownership The unit gates its own reader in a virtual scheduler over two temporary directories. No sleep or host process is required.
func TestImportTargetsShareOverlappingQuestions(t *testing.T) {
  root := t.TempDir()
  var queries []string
  for _, dir := range []string{"a", "b"} {
    name := filepath.Join(root, dir, "file")
    writeFile(t, name+".ts", "export {};\n")
    queries = append(queries, name, name+"~missing")
  }
  serial := newImportTargets()
  for i, query := range queries {
    if serial.resolve(query).ok != (i%2 == 0) {
      t.Fatalf("unexpected serial answer to %s", query)
    }
  }
  synctest.Test(t, func(t *testing.T) {
    index := newImportTargets()
    index.inputs = newProjectInputReader(newInputObservationFS(osvfs.FS()))
    release := make(chan struct{})
    var reads atomic.Int32
    physical := index.inputs.physicalPath
    index.inputs.physicalPath = func(name string) *string {
      reads.Add(1)
      <-release
      return physical(name)
    }
    answers := make([]*importTarget, 8*len(queries))
    for i := range answers {
      go func() { answers[i] = index.resolve(queries[i%len(queries)]) }()
    }
    synctest.Wait()
    before := reads.Load()
    close(release)
    synctest.Wait()
    if before != 2 || reads.Load() != 4 || index.work.proofs != 2 {
      t.Errorf("cold directory readings: %d started, %d path calls and %d proofs, want 2, 4 and 2", before, reads.Load(), index.work.proofs)
    }
    if index.work.stats != serial.work.stats || serial.work.stats == 0 || index.work.resolutions != len(queries) {
      t.Errorf("overlapping work = %+v, serial = %+v", index.work, serial.work)
    }
    for i, answer := range answers {
      if answer == nil || answer != answers[i%len(queries)] || answer.ok != (i%2 == 0) {
        t.Fatalf("answer %d = %+v", i, answer)
      }
    }
  })
}
