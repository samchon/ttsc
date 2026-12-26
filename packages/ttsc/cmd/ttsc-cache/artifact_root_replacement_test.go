package main

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "io"
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "syscall"
  "testing"
)

// TestArtifactRootReplacement verifies the path Go opens after a root moves.
//
//  1. Move the store's parent before a warm operation or during cold verification.
//  2. Give the original path a different file with the same size and timestamp.
//  3. Require rejection, then put a hard link to the verified file at that path.
//  4. Check pin reuse across two reads, including when Windows denied the move.
//
// @evidence contracts/testing.md#behavioral-verification The filesystem moves an ancestor while the store still has a rooted handle.
// @evidence contracts/testing.md#independent-expectations A reader at the original pathname sees different bytes until the original file is linked there.
// @evidence contracts/testing.md#distinguishing-cases A cold put checks a peer file. A warm put reuses its pin. Neither can return a different file at DiskPath.
// @evidence contracts/testing.md#execution-ownership A synchronous verifier and temporary directories control the move. Windows sharing failures leave the original file intact.
func TestArtifactRootReplacement(t *testing.T) {
  for _, mode := range []string{"cold get", "cold put", "warm get", "warm put"} {
    t.Run(mode, func(t *testing.T) {
      parent := filepath.Join(t.TempDir(), "parent")
      root := filepath.Join(parent, "cache")
      store, err := openArtifactStore(root, nil)
      if err != nil {
        t.Fatal(err)
      }
      defer func() {
        if store != nil {
          store.close()
        }
      }()
      action := strings.Repeat("a", 64)
      sum := sha256.Sum256([]byte("good"))
      output := hex.EncodeToString(sum[:])
      put := func() (string, error) {
        return store.put(action, output, 4, strings.NewReader("good"))
      }
      path, err := put()
      if err != nil {
        t.Fatal(err)
      }
      info, err := os.Stat(path)
      if err != nil {
        t.Fatal(err)
      }
      cold := strings.HasPrefix(mode, "cold")
      if cold {
        if err := store.close(); err != nil {
          t.Fatal(err)
        }
        store, err = openArtifactStore(root, nil)
        if err != nil {
          t.Fatal(err)
        }
      }
      moved := parent + ".old"
      denied := false
      replace := func() {
        t.Helper()
        err := os.Rename(parent, moved)
        const sharingViolation = syscall.Errno(32)
        if runtime.GOOS == "windows" && (errors.Is(err, os.ErrPermission) || errors.Is(err, sharingViolation)) {
          denied = true
          return
        }
        if err != nil {
          t.Fatal(err)
        }
        if err := os.MkdirAll(filepath.Dir(path), 0700); err != nil {
          t.Fatal(err)
        }
        if err := os.WriteFile(path, []byte("edit"), 0600); err != nil {
          t.Fatal(err)
        }
        if err := os.Chtimes(path, info.ModTime(), info.ModTime()); err != nil {
          t.Fatal(err)
        }
      }
      checks := 0
      store.verifyBody = func(reader io.Reader, value mapping) error {
        checks++
        if err := verifyBody(reader, value); err != nil {
          return err
        }
        if cold && checks == 1 {
          replace()
        }
        return nil
      }
      if !cold {
        replace()
      }
      var location string
      var hit bool
      if strings.HasSuffix(mode, "put") {
        location, err = put()
        hit = err == nil
      } else {
        _, location, hit, err = store.get(action)
      }
      wantChecks := 0
      if cold {
        wantChecks = 1
      }
      if checks != wantChecks {
        t.Fatalf("verification count = %d, want %d", checks, wantChecks)
      }
      if denied {
        if err != nil || !hit || location != path {
          t.Fatalf("denied move: path=%q hit=%v err=%v", location, hit, err)
        }
      } else {
        if err == nil || hit || location != "" {
          t.Fatalf("served a replaced DiskPath: path=%q hit=%v err=%v", location, hit, err)
        }
        if cold {
          if len(store.pins) != 0 {
            t.Fatal("retained a rejected cold pin")
          }
          wantChecks++
        }
        if err := os.Remove(path); err != nil {
          t.Fatal(err)
        }
        if err := os.Link(filepath.Join(moved, "cache", "overlay", "bodies", output), path); err != nil {
          t.Fatal(err)
        }
      }
      for range 2 {
        _, location, hit, err := store.get(action)
        if err != nil || !hit || location != path || checks != wantChecks {
          t.Fatalf("original file: path=%q hit=%v checks=%d want=%d err=%v", location, hit, checks, wantChecks, err)
        }
        if data, err := os.ReadFile(location); err != nil || string(data) != "good" {
          t.Fatalf("original bytes = %q err=%v", data, err)
        }
      }
    })
  }
}
