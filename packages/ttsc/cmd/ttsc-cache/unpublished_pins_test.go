package main

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestUnpublishedPins verifies that a rejected index creates no reader obligation.
//
//  1. Publish one four-byte output.
//  2. Block a second index with a nonempty directory and try two new outputs.
//  3. Fail with the original output too, then read the first answer again.
//
// @evidence contracts/testing.md#behavioral-verification The real rename fails after the store has validated the output. Accounting reports all open pins.
// @evidence contracts/testing.md#independent-expectations Only the four bytes of the first publication were ever returned.
// @evidence contracts/testing.md#distinguishing-cases A new pin has to be released while a previously served one must survive the same failure.
// @evidence contracts/testing.md#execution-ownership A temporary directory owns the index and bodies. There is no subprocess.
func TestUnpublishedPins(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  good, blocked := strings.Repeat("a", 64), strings.Repeat("b", 64)
  put := func(action, body string) (string, error) {
    sum := sha256.Sum256([]byte(body))
    return store.put(action, hex.EncodeToString(sum[:]), int64(len(body)), strings.NewReader(body))
  }
  path, err := put(good, "kept")
  if err != nil {
    t.Fatal(err)
  }
  index := filepath.Join(store.path, "overlay", "actions", blocked)
  if err := os.MkdirAll(filepath.Join(index, "child"), 0700); err != nil {
    t.Fatal(err)
  }
  for _, body := range []string{"new", "another", "kept"} {
    if _, err := put(blocked, body); err == nil {
      t.Fatal("unreplaceable index succeeded")
    }
    if usage, err := accountArtifactStore(store); err != nil || usage.PinnedBytes != 4 {
      t.Errorf("pinned bytes after refusing %s = %d, want 4, err=%v", body, usage.PinnedBytes, err)
    }
  }
  if _, location, hit, err := store.get(good); err != nil || !hit || location != path {
    t.Fatalf("published answer: %q %v %v", location, hit, err)
  }
}
