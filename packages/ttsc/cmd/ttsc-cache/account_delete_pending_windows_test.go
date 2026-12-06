package main

import (
  "errors"
  "os"
  "path/filepath"
  "testing"

  "golang.org/x/sys/windows"
)

// TestAccountArtifactStoreDeletePending verifies that a Windows staging entry
// marked for deletion leaves the current accounting snapshot.
//
//  1. Write a lock, a kept file and an empty staging directory.
//  2. Mark the lock and directory for deletion after each parent is listed, and
//     hold their native handles so rooted metadata still returns access denied.
//  3. Require the accounting to include only the kept file.
//
// @evidence contracts/testing.md#behavioral-verification Calls production accounting with real rooted entry observations. Native file disposition changes the exact listed paths before accounting stats them.
// @evidence contracts/testing.md#independent-expectations Native handles keep the two authored removals pending. The remaining file contains the literal four bytes kept, independent of how accounting traverses paths.
// @evidence contracts/testing.md#distinguishing-cases A delete-pending file and directory contrast with an ordinary staged file. TestAccountArtifactStore covers complete unlink and the storage policy bounds.
// @evidence contracts/testing.md#execution-ownership This Windows Go test owns an actual temporary store and releases its file handles when the test settles. It starts no child or transfer.
func TestAccountArtifactStoreDeletePending(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  const lock = "base/staging/held.lock"
  const staged = "overlay/staging/transient"
  if err := store.root.WriteFile(lock, []byte("lockowner"), 0600); err != nil {
    t.Fatal(err)
  }
  if err := store.root.WriteFile("base/staging/keep.bin", []byte("kept"), 0600); err != nil {
    t.Fatal(err)
  }
  if err := store.root.Mkdir(staged, 0700); err != nil {
    t.Fatal(err)
  }
  removals := map[string]string{"base/staging": lock, "overlay/staging": staged}
  store.accountingListed = func(directory string) {
    name, ok := removals[directory]
    if !ok {
      return
    }
    delete(removals, directory)
    path, err := windows.UTF16PtrFromString(filepath.Join(store.path, filepath.FromSlash(name)))
    if err != nil {
      t.Fatal(err)
    }
    handle, err := windows.CreateFile(path, windows.DELETE,
      windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
      nil, windows.OPEN_EXISTING, windows.FILE_FLAG_BACKUP_SEMANTICS, 0)
    if err != nil {
      t.Fatal(err)
    }
    t.Cleanup(func() {
      if err := windows.CloseHandle(handle); err != nil {
        t.Error(err)
      }
    })
    pending := byte(1)
    if err := windows.SetFileInformationByHandle(handle, windows.FileDispositionInfo, &pending, 1); err != nil {
      t.Fatal(err)
    }
    if _, err := store.root.Lstat(name); !errors.Is(err, os.ErrPermission) {
      t.Fatalf("%s: rooted stat did not observe access denied while deletion is pending: %v", name, err)
    }
  }
  accounting, err := accountArtifactStore(store)
  if err != nil {
    t.Fatal(err)
  }
  if len(removals) != 0 || accounting.StagingFiles != 1 || accounting.StagingBytes != 4 {
    t.Fatalf("expected only the four-byte retained file, got %+v; remaining dispositions: %v", accounting, removals)
  }
}
