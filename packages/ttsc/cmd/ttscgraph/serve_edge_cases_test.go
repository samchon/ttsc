package main

import (
  "crypto/sha256"
  "encoding/binary"
  "path/filepath"
  "strings"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

type stubDirectoryLinksFS struct {
  shimvfs.FS
  entries shimvfs.Entries
}

func (s stubDirectoryLinksFS) GetAccessibleEntries(shimtspath.RootedDirectoryPath) shimvfs.Entries {
  return s.entries
}

// TestServeEdgeCases verifies three defensive boundaries in ttscgraph:
//
//  1. loadedInputs.contradicts detects a directory child changing into a link
//     even when the child's name in Directories stays unchanged (#4007).
//  2. normalizeServeGraphProvenance rejects colliding source spellings whose
//     checker or disk digests disagree at the same wire identity.
//  3. readStoredStep rejects a step whose header passes SHA-256 framing but
//     contains corrupt gob data.
//
// @evidence contracts/testing.md#behavioral-verification Calls loadedInputs.contradicts, normalizeServeGraphProvenance and readStoredStep directly with targeted in-memory and temp-path fixtures.
// @evidence contracts/testing.md#independent-expectations Added symlink membership in a watched directory must contradict prior listing proof, disagreeing digests at one wire identity must fail, and corrupt gob headers must fail decoding despite valid frame hashes.
// @evidence contracts/testing.md#distinguishing-cases Isolates directory-link invalidation (#4007), colliding wire-identity digest mismatches and post-hash gob decode failure.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by cmd/ttscgraph using a stub vfs.FS and in-memory frames without spawning child processes.
func TestServeEdgeCases(t *testing.T) {
  dir := t.TempDir()
  observed := inputledger.ObserveListing(shimvfs.Entries{
    Directories: []string{"sub"},
  })
  loaded := &loadedInputs{
    fs: stubDirectoryLinksFS{
      entries: shimvfs.Entries{
        Directories: []string{"sub"},
        Symlinks:    map[string]struct{}{"sub": {}},
      },
    },
    caseSensitivity: shimtspath.CaseSensitive,
    answers:         map[string]driver.TransformInputObservation{},
  }
  loaded.answers[loaded.key(dir)] = driver.TransformInputObservation{
    AccessibleEntries: observed.AccessibleEntries,
    DirectoryLinks:    []string{},
  }
  if !loaded.contradicts(dir, diskState{Exists: true, DirectoryEntries: true}) {
    t.Error("contradicts() = false when DirectoryLinks gained a symlink, want true")
  }

  paths := graph.NewWirePaths(dir)
  sourceA := filepath.Join(dir, "src", "index.ts")
  sourceB := filepath.Join(dir, "src", ".", "index.ts")
  _, _, err := normalizeServeGraphProvenance(paths, graph.Provenance{
    Sources: []graph.SourceDigest{
      {File: sourceA, Checker: "aaa", Disk: "111"},
      {File: sourceB, Checker: "bbb", Disk: "111"},
    },
  })
  if err == nil || !strings.Contains(err.Error(), "collide at wire identity") {
    t.Errorf("normalizeServeGraphProvenance collision error = %v, want wire identity collision", err)
  }

  corruptHeader := []byte("not-a-valid-gob-stream")
  sum := sha256.Sum256(corruptHeader)
  frame := make([]byte, storedStepFrame+len(corruptHeader))
  binary.LittleEndian.PutUint64(frame[:8], uint64(len(corruptHeader)))
  copy(frame[8:storedStepFrame], sum[:])
  copy(frame[storedStepFrame:], corruptHeader)
  if _, _, ok := readStoredStep(frame); ok {
    t.Error("readStoredStep(corrupt gob with valid sha256) = true, want false")
  }
}
