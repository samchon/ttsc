package main

import (
  "os"
  "path/filepath"
  "sync"
  "testing"
)

// TestServeAbsentCandidatesShareTheirMissingDirectory verifies a resolution
// candidate below a missing directory costs no metadata call of its own, and
// still appears once its directory does (samchon/ttsc#1975).
//
//  1. Capture three candidates below one missing directory and count metadata
//     calls.
//  2. Require the first missing ancestor to be asked exactly once and nothing
//     below it to be asked.
//  3. Create one of them and expect a change.
//
// @evidence contracts/testing.md#behavioral-verification captureDiskStates and diskStatesChanged observe a real missing directory and a real created file.
// @evidence contracts/testing.md#independent-expectations The bound follows from the issue: the directories answer for every candidate below them, so no candidate is asked. node_modules is the first missing ancestor, so its one answer also covers dep without asking dep.
// @evidence contracts/testing.md#distinguishing-cases An unshared lookup asks node_modules once per candidate, three times; a shared one asks it once even when the candidates are captured concurrently. A missing directory contrasts with one that now holds a candidate.
// @evidence contracts/testing.md#execution-ownership Go unit test: only the metadata operation is wrapped, in this process.
func TestServeAbsentCandidatesShareTheirMissingDirectory(t *testing.T) {
  root := t.TempDir()
  missing := filepath.Join(root, "node_modules", "dep")
  inputs := []auxiliaryInput{}
  for _, name := range []string{"index.ts", "index.tsx", "index.d.ts"} {
    inputs = append(inputs, auxiliaryInput{path: filepath.Join(missing, name)})
  }
  disk := newDiskWitness(root)
  asked := map[string]int{}
  var mutex sync.Mutex
  disk.metadata = func(path string) diskMetadata {
    mutex.Lock()
    asked[path]++
    mutex.Unlock()
    return readDiskMetadata(path)
  }
  disk.begin()
  clear(asked)
  previous := captureDiskStates(disk, inputs)
  for path, count := range asked {
    if path == missing || filepath.Dir(path) == missing {
      t.Fatalf("%s below the missing node_modules was asked %d times", path, count)
    }
  }
  if count := asked[filepath.Dir(missing)]; count != 1 {
    t.Fatalf("the missing node_modules was asked %d times, want once", count)
  }
  if diskStatesChanged(disk, previous) {
    t.Fatal("missing candidates changed")
  }
  if err := os.MkdirAll(missing, 0o755); err != nil {
    t.Fatal(err)
  }
  if diskStatesChanged(disk, previous) {
    t.Fatal("an empty directory is no candidate")
  }
  if err := os.WriteFile(filepath.Join(missing, "index.d.ts"), []byte("export {};\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  if !diskStatesChanged(disk, previous) {
    t.Fatal("a created candidate was not reported")
  }
}
