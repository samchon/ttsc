package main

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "strings"
  "testing"
  "time"
)

// TestArtifactStoreChangedPin verifies that verification belongs to the pinned file.
//
// Verifies: an equal-length change during one store lifetime cannot reuse an old digest.
// 1. Publish a body and read it twice while the pin is live.
// 2. Rewrite the file or replace it with another file of the same size and timestamp.
// 3. Require the store to refuse the new bytes without reopening the store.
//
// @evidence contracts/testing.md#behavioral-verification The actual store publishes the mapping, owns the pin and decides the later hit.
// @evidence contracts/testing.md#independent-expectations Only the original literal hashes to the declared output. Both alternatives have the same length.
// @evidence contracts/testing.md#distinguishing-cases A changed time on the same file and a changed file with the same time exercise separate checks. The intact reads must share one pin.
// @evidence contracts/testing.md#execution-ownership The unit uses only temporary files and direct calls. A replacement is attempted where the filesystem allows renaming an open file.
func TestArtifactStoreChangedPin(t *testing.T) {
  for _, mode := range []string{"rewrite", "replace"} {
    t.Run(mode, func(t *testing.T) {
      store, err := openArtifactStore(t.TempDir(), nil)
      if err != nil {
        t.Fatal(err)
      }
      defer store.close()
      action := strings.Repeat("a", 64)
      sum := sha256.Sum256([]byte("body"))
      name, err := store.put(action, hex.EncodeToString(sum[:]), 4, strings.NewReader("body"))
      if err != nil {
        t.Fatal(err)
      }
      for range 2 {
        if _, location, hit, err := store.get(action); err != nil || !hit || location != name {
          t.Fatalf("intact body: %q %v %v", location, hit, err)
        }
      }
      if usage, err := accountArtifactStore(store); err != nil || usage.PinnedBytes != 4 {
        t.Fatalf("pinned bytes: %d %v", usage.PinnedBytes, err)
      }
      before, err := os.Stat(name)
      if err != nil {
        t.Fatal(err)
      }
      stamp := before.ModTime()
      if mode == "replace" {
        if err := os.Rename(name, name+".old"); err != nil {
          t.Skipf("cannot rename a pinned body: %v", err)
        }
      } else {
        stamp = stamp.Add(-time.Hour)
      }
      if err := os.WriteFile(name, []byte("edit"), 0600); err != nil {
        t.Fatal(err)
      }
      if err := os.Chtimes(name, stamp, stamp); err != nil {
        t.Fatal(err)
      }
      if _, _, hit, err := store.get(action); err == nil || hit {
        t.Fatalf("changed pinned body returned: hit=%v err=%v", hit, err)
      }
    })
  }
}
