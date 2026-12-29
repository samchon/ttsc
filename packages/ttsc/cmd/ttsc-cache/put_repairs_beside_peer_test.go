package main

import (
  "crypto/sha256"
  "encoding/hex"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestPutRepairsBesidePeer verifies that builds sharing one damaged body repair
// it at the same time without failing each other.
//
//  1. Let a peer repair the body while the first put still reads the damage.
//  2. Require both puts and later lookups of both stores to serve the output.
//  3. Damage a pinned body and put again, then require the new file.
//  4. Refuse incoming bytes of another digest and keep the damage unserved.
//
// @evidence contracts/testing.md#behavioral-verification Two production stores share one directory, and the peer's whole put runs inside the first store's digest check.
// @evidence contracts/testing.md#independent-expectations The literal body is the only text with the declared digest, so both answers must read back as that text.
// @evidence contracts/testing.md#distinguishing-cases A peer's repair during the check, a body damaged after it was pinned and incoming bytes that prove nothing are separate steps.
// @evidence contracts/testing.md#execution-ownership A synchronous verifier orders the two stores in one temporary directory without a process or a clock.
func TestPutRepairsBesidePeer(t *testing.T) {
  root := t.TempDir()
  open := func() *artifactStore {
    store, err := openArtifactStore(root, nil)
    if err != nil {
      t.Fatal(err)
    }
    t.Cleanup(func() { store.close() })
    return store
  }
  action := strings.Repeat("a", 64)
  sum := sha256.Sum256([]byte("body"))
  output := hex.EncodeToString(sum[:])
  body := filepath.Join(root, "overlay", "bodies", output)
  // Opening a store creates the directory the damaged body lies in.
  first, peer := open(), open()
  if err := os.WriteFile(body, []byte("edit"), 0600); err != nil {
    t.Fatal(err)
  }
  put := func(store *artifactStore) {
    t.Helper()
    if _, err := store.put(action, output, 4, strings.NewReader("body")); err != nil {
      t.Fatalf("put: %v", err)
    }
  }
  serve := func(store *artifactStore) {
    t.Helper()
    _, location, hit, err := store.get(action)
    if err != nil || !hit {
      t.Fatalf("lookup: hit=%v err=%v", hit, err)
    }
    if raw, err := os.ReadFile(location); err != nil || string(raw) != "body" {
      t.Fatalf("Go reads %q %v", raw, err)
    }
  }
  repaired := false
  first.verifyBody = func(reader io.Reader, value mapping) error {
    err := verifyBody(reader, value)
    if !repaired {
      repaired = true
      put(peer)
    }
    return err
  }
  put(first)
  if !repaired {
    t.Fatal("the damaged body was never read")
  }
  serve(first)
  serve(peer)

  // The pin still holds the intact file, and its name leads to a short one.
  if err := os.Truncate(body, 1); err != nil {
    t.Fatal(err)
  }
  if _, _, hit, err := first.get(action); err == nil || hit {
    t.Fatalf("a short body was served: hit=%v err=%v", hit, err)
  }
  if _, err := first.put(action, output, 4, strings.NewReader("edit")); err == nil {
    t.Fatal("bytes of another digest repaired a body")
  }
  if _, _, hit, err := first.get(action); err == nil || hit {
    t.Fatalf("a refused put changed the damaged body: hit=%v err=%v", hit, err)
  }
  put(first)
  serve(first)
  serve(peer)
}
