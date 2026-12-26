package main

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestArtifactDiskPaths verifies the absolute paths required by Go's cache protocol.
//
//  1. Open a relative root and put a four-byte output.
//  2. Read the action back and open both returned paths from another directory.
//
// @evidence contracts/testing.md#behavioral-verification Both store operations supply paths to an ordinary file reader.
// @evidence contracts/testing.md#independent-expectations Go requires an absolute DiskPath for both responses. The reader expects the original four bytes.
// @evidence contracts/testing.md#distinguishing-cases A relative root can give a working relative path only while the reader shares the original directory.
// @evidence contracts/testing.md#execution-ownership The test owns a temporary working directory and restores it with testing.T.Chdir.
func TestArtifactDiskPaths(t *testing.T) {
  t.Chdir(t.TempDir())
  store, err := openArtifactStore("cache", nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  action := strings.Repeat("a", 64)
  sum := sha256.Sum256([]byte("good"))
  put, err := store.put(action, hex.EncodeToString(sum[:]), 4, strings.NewReader("good"))
  if err != nil {
    t.Fatal(err)
  }
  t.Chdir(t.TempDir())
  _, get, hit, err := store.get(action)
  if err != nil || !hit {
    t.Fatalf("lookup from another directory: hit=%v err=%v", hit, err)
  }
  for _, result := range []struct{ operation, location string }{{"put", put}, {"get", get}} {
    if !filepath.IsAbs(result.location) {
      t.Errorf("%s returned a relative DiskPath: %q", result.operation, result.location)
    }
    if data, err := os.ReadFile(result.location); err != nil || string(data) != "good" {
      t.Errorf("%s returned unreadable output: %q err=%v", result.operation, data, err)
    }
  }
}
