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

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
)

// TestArtifactLookupDuringRepair verifies the path offered to Go after a cold read.
//
//  1. Withdraw the marker or replace a file just after its body passes verification.
//  2. Require a miss for a new or withdrawn admission and an error for invalid files.
//  3. Restore the pack and require exactly one fresh verification across two hits.
//  4. Withdraw and restore admission again with the verified pin still live.
//
// @evidence contracts/testing.md#behavioral-verification The store hashes the file before a synchronous filesystem change inside its verifier.
// @evidence contracts/testing.md#independent-expectations A republished marker admits a new lookup. An interrupted lookup has only checked the earlier generation.
// @evidence contracts/testing.md#distinguishing-cases Replacement preserves size and modification time. Withdrawal leaves the verified file intact.
// @evidence contracts/testing.md#execution-ownership A temporary store owns the files and pins. Windows can deny renaming an open file, leaving the original hit valid.
func TestArtifactLookupDuringRepair(t *testing.T) {
  for _, mode := range []string{"withdraw", "republish", "replace marker", "replace body"} {
    t.Run(mode, func(t *testing.T) {
      pack := packageartifacts.Pack{Name: "base", SHA256: strings.Repeat("a", 64), FileCount: 1}
      sum := sha256.Sum256([]byte("good"))
      action := packageartifacts.Action{Pack: pack.Name, ActionID: strings.Repeat("c", 64), OutputID: hex.EncodeToString(sum[:]), BodyLength: 4}
      store, err := openArtifactStore(t.TempDir(), &packageartifacts.Manifest{
        Packs: []packageartifacts.Pack{pack}, Actions: []packageartifacts.Action{action},
      })
      if err != nil {
        t.Fatal(err)
      }
      defer store.close()
      folder := filepath.Join(store.path, "base", "packs", pack.Name+"-"+pack.SHA256)
      if err := os.MkdirAll(filepath.Join(folder, "bodies"), 0700); err != nil {
        t.Fatal(err)
      }
      body := filepath.Join(folder, "bodies", action.OutputID)
      marker := filepath.Join(folder, ".complete")
      if err := os.WriteFile(body, []byte("good"), 0600); err != nil {
        t.Fatal(err)
      }
      if err := os.WriteFile(marker, []byte(pack.SHA256+"\n"), 0600); err != nil {
        t.Fatal(err)
      }
      target, replacement := marker, strings.Repeat("b", 64)+"\n"
      if mode == "republish" {
        replacement = pack.SHA256 + "\n"
      } else if mode == "replace body" {
        target, replacement = body, "edit"
      }
      info, err := os.Stat(target)
      if err != nil {
        t.Fatal(err)
      }
      checks := 0
      var renameErr, writeErr error
      denied := false
      store.verifyBody = func(reader io.Reader, value mapping) error {
        checks++
        if err := verifyBody(reader, value); err != nil || checks != 1 {
          return err
        }
        renameErr = os.Rename(target, target+".old")
        const sharingViolation = syscall.Errno(32)
        if runtime.GOOS == "windows" && mode == "replace body" &&
          (errors.Is(renameErr, os.ErrPermission) || errors.Is(renameErr, sharingViolation)) {
          denied = true
          return nil
        }
        if renameErr != nil || mode == "withdraw" {
          return renameErr
        }
        writeErr = os.WriteFile(target, []byte(replacement), 0600)
        if writeErr == nil {
          writeErr = os.Chtimes(target, info.ModTime(), info.ModTime())
        }
        return writeErr
      }
      _, location, hit, err := store.get(action.ActionID)
      if denied {
        if err != nil || !hit || location != body {
          t.Fatalf("denied replacement: path=%q hit=%v err=%v", location, hit, err)
        }
        if data, err := os.ReadFile(location); err != nil || string(data) != "good" {
          t.Fatalf("unmoved body: %q err=%v", data, err)
        }
        if _, location, hit, err := store.get(action.ActionID); err != nil || !hit || location != body || checks != 1 {
          t.Fatalf("unmoved pin: path=%q hit=%v checks=%d err=%v", location, hit, checks, err)
        }
        return
      }
      if renameErr != nil || writeErr != nil || checks != 1 {
        t.Fatalf("repair setup: rename=%v write=%v checks=%d", renameErr, writeErr, checks)
      }
      if mode == "withdraw" || mode == "republish" {
        if err != nil || hit || location != "" {
          t.Fatalf("served a pack after marker withdrawal: path=%q hit=%v err=%v", location, hit, err)
        }
      } else if err == nil || hit || location != "" {
        t.Fatalf("served the replacement path: path=%q hit=%v err=%v", location, hit, err)
      }
      if mode != "withdraw" {
        if err := os.Remove(target); err != nil {
          t.Fatal(err)
        }
      }
      if len(store.pins) != 0 {
        t.Fatal("retained an unserved pin")
      }
      if err := os.Rename(target+".old", target); err != nil {
        t.Fatal(err)
      }
      for range 2 {
        if _, location, hit, err := store.get(action.ActionID); err != nil || !hit || location != body {
          t.Fatalf("restored pack: path=%q hit=%v err=%v", location, hit, err)
        }
      }
      if err := os.Rename(marker, marker+".old"); err != nil {
        t.Fatal(err)
      }
      if _, location, hit, err := store.get(action.ActionID); err != nil || hit || location != "" {
        t.Fatalf("withdrawn pack with a live pin: path=%q hit=%v err=%v", location, hit, err)
      }
      if err := os.Rename(marker+".old", marker); err != nil {
        t.Fatal(err)
      }
      if _, location, hit, err := store.get(action.ActionID); err != nil || !hit || location != body {
        t.Fatalf("readmitted pack: path=%q hit=%v err=%v", location, hit, err)
      }
      if checks != 2 {
        t.Fatalf("body checks = %d, want one rejected read and one restored read", checks)
      }
    })
  }
}
