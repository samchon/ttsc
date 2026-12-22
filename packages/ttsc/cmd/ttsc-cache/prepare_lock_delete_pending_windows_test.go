package main

import (
  "context"
  "errors"
  "os"
  "path/filepath"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
  "golang.org/x/sys/windows"
)

// TestPrepareSelectedPackWaitsOutDeletePendingLock verifies that a preparation
// guard still being deleted, as by `ttsc clean`, makes preparation wait, not
// fail.
//
// Windows refuses a create over a delete-pending name with the same
// access-denied error as a directory that denies the create. Only this one
// clears by itself.
//
//  1. Leave a former lock delete-pending behind an open handle.
//  2. Admit the pack as a concurrent preparation would.
//  3. Require preparation to report the admitted pack without an error.
//
// @evidence contracts/testing.md#behavioral-verification Calls production pack preparation against a real store whose lock name carries a native delete disposition. Confirms the exclusive create is refused with access denied first, then asserts the returned download flag and error.
// @evidence contracts/testing.md#independent-expectations The held handle keeps the authored lock delete-pending, so the exclusive create is refused with access denied. The authored completion receipt and empty action list make the pack admitted without any download.
// @evidence contracts/testing.md#distinguishing-cases TestPrepareSelectedPackReportsDeniedLockCreation denies the create with no lock present and requires the permission error. Here the same error comes from a pending deletion and must be waited out.
// @evidence contracts/testing.md#execution-ownership This Windows Go test owns a temporary store, closes its native handle when the test settles and starts no child or transfer.
func TestPrepareSelectedPackWaitsOutDeletePendingLock(t *testing.T) {
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  pack := packageartifacts.Pack{Name: "pending", SHA256: "1111111111111111111111111111111111111111111111111111111111111111"}
  lock := filepath.Join(store.path, "base", "staging", pack.Name+"-"+pack.SHA256+preparationGuardSuffix)
  if err := os.MkdirAll(filepath.Dir(lock), 0700); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(lock, []byte("former owner"), 0600); err != nil {
    t.Fatal(err)
  }
  name, err := windows.UTF16PtrFromString(lock)
  if err != nil {
    t.Fatal(err)
  }
  handle, err := windows.CreateFile(name, windows.DELETE,
    windows.FILE_SHARE_READ|windows.FILE_SHARE_WRITE|windows.FILE_SHARE_DELETE,
    nil, windows.OPEN_EXISTING, 0, 0)
  if err != nil {
    t.Fatal(err)
  }
  defer windows.CloseHandle(handle)
  pending := byte(1)
  if err := windows.SetFileInformationByHandle(handle, windows.FileDispositionInfo, &pending, 1); err != nil {
    t.Fatal(err)
  }
  relative := filepath.ToSlash(filepath.Join("base", "staging", filepath.Base(lock)))
  if file, err := store.root.OpenFile(relative, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0600); !errors.Is(err, os.ErrPermission) {
    if file != nil {
      file.Close()
    }
    t.Fatalf("exclusive create over the delete-pending lock: %v", err)
  }

  admitted := filepath.Join(store.path, "base", "packs", pack.Name+"-"+pack.SHA256)
  if err := os.MkdirAll(admitted, 0700); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(admitted, ".complete"), []byte(pack.SHA256+"\n"), 0600); err != nil {
    t.Fatal(err)
  }
  ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
  defer cancel()
  downloaded, err := prepareSelectedPack(ctx, store, pack, nil, &preparationReceipt{})
  if err != nil || downloaded {
    t.Fatalf("delete-pending lock: downloaded=%v error=%v", downloaded, err)
  }
}
