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

// TestPutVerification verifies the lifetime of the digest of an incoming body.
//
//  1. Count file checks for a new body, a preexisting one and a damaged one.
//  2. Look up the published action again or require a miss after refusal.
//  3. Reopen each successful store and require one fresh check for two hits.
//
// @evidence contracts/testing.md#behavioral-verification The counter delegates to the production verifier on each actual file read.
// @evidence contracts/testing.md#independent-expectations The incoming bytes prove only the file linked by this put. Other files must establish their own digest.
// @evidence contracts/testing.md#distinguishing-cases Identical and corrupt existing files have equal length. Reopening discards the earlier proof.
// @evidence contracts/testing.md#execution-ownership All puts, reads and counters are local to a temporary store in the Go unit.
func TestPutVerification(t *testing.T) {
  for _, mode := range []string{"fresh", "existing", "damaged"} {
    t.Run(mode, func(t *testing.T) {
      root := t.TempDir()
      checks := 0
      open := func() *artifactStore {
        store, err := openArtifactStore(root, nil)
        if err != nil {
          t.Fatal(err)
        }
        store.verifyBody = func(body io.Reader, value mapping) error {
          checks++
          return verifyBody(body, value)
        }
        t.Cleanup(func() { store.close() })
        return store
      }
      store := open()
      action := strings.Repeat("a", 64)
      sum := sha256.Sum256([]byte("body"))
      output := hex.EncodeToString(sum[:])
      want := 0
      if mode != "fresh" {
        want++
        text := "body"
        if mode == "damaged" {
          text = "edit"
        }
        if err := os.WriteFile(filepath.Join(root, "overlay", "bodies", output), []byte(text), 0600); err != nil {
          t.Fatal(err)
        }
      }
      _, err := store.put(action, output, 4, strings.NewReader("body"))
      if (err != nil) != (mode == "damaged") {
        t.Fatalf("put: %v", err)
      }
      if _, _, hit, err := store.get(action); err != nil || hit != (mode != "damaged") {
        t.Fatalf("lookup: hit=%v err=%v", hit, err)
      }
      if checks != want {
        t.Errorf("body checks after put and lookup = %d, want %d", checks, want)
      }
      if mode == "damaged" {
        return
      }
      checks = 0
      reader := open()
      for range 2 {
        if _, _, hit, err := reader.get(action); err != nil || !hit {
          t.Fatalf("independent reader: hit=%v err=%v", hit, err)
        }
      }
      if checks != 1 {
        t.Errorf("independent body checks = %d, want 1", checks)
      }
    })
  }
}
