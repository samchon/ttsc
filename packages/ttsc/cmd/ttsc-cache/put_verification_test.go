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

// TestPutVerification verifies the lifetime of the digest of an incoming body
// and the repair of a body that differs from its record.
//
//  1. Count file checks for a new body, an intact one and each kind of damage.
//  2. Look up the published action again and read the body Go would open.
//  3. Reopen the store and require one fresh check for two hits.
//
// @evidence contracts/testing.md#behavioral-verification The counter delegates to the production verifier on each actual file read, and the bytes are read at the returned path.
// @evidence contracts/testing.md#independent-expectations The incoming bytes prove only the file written by this put. Other files must establish their own digest.
// @evidence contracts/testing.md#distinguishing-cases An intact and a changed file have equal length. A short file, a folder with contents and a link fail before any read. Reopening discards the earlier proof.
// @evidence contracts/testing.md#execution-ownership All puts, reads and counters are local to a temporary store in the Go unit.
func TestPutVerification(t *testing.T) {
  for _, mode := range []string{"fresh", "existing", "changed", "truncated", "folder", "link"} {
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
      body := filepath.Join(root, "overlay", "bodies", output)
      target := filepath.Join(root, "receipts", "copy")
      write := func(path, text string) {
        t.Helper()
        if err := os.WriteFile(path, []byte(text), 0600); err != nil {
          t.Fatal(err)
        }
      }
      // Only a file of the right length is read before the put decides.
      want := 0
      switch mode {
      case "existing":
        write(body, "body")
        want = 1
      case "changed":
        write(body, "edit")
        want = 1
      case "truncated":
        write(body, "bod")
      case "folder":
        if err := os.Mkdir(body, 0700); err != nil {
          t.Fatal(err)
        }
        write(filepath.Join(body, "child"), "body")
      case "link":
        write(target, "body")
        if err := os.Symlink(target, body); err != nil {
          // Windows allows links only to privileged users. The other kinds
          // of damage take the same path.
          t.Logf("no link: %v", err)
          return
        }
      }
      location, err := store.put(action, output, 4, strings.NewReader("body"))
      if err != nil {
        t.Fatalf("put over a body that is %s: %v", mode, err)
      }
      if _, found, hit, err := store.get(action); err != nil || !hit || found != location {
        t.Fatalf("lookup: path=%q hit=%v err=%v", found, hit, err)
      }
      if checks != want {
        t.Errorf("body checks after put and lookup = %d, want %d", checks, want)
      }
      if info, err := os.Lstat(location); err != nil || !info.Mode().IsRegular() {
        t.Fatalf("Go opens no regular file: %v %v", info, err)
      }
      if raw, err := os.ReadFile(location); err != nil || string(raw) != "body" {
        t.Fatalf("Go reads %q %v", raw, err)
      }
      if mode == "link" {
        if raw, err := os.ReadFile(target); err != nil || string(raw) != "body" {
          t.Fatalf("the repair followed the link: %q %v", raw, err)
        }
      }
      if staged, err := os.ReadDir(filepath.Join(root, "overlay", "staging")); err != nil || len(staged) != 0 {
        t.Fatalf("a put left its stage: %v %v", staged, err)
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
