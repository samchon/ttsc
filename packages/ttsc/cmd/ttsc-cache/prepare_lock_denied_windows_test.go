package main

import (
  "context"
  "errors"
  "os"
  "path/filepath"
  "testing"
  "unsafe"

  "github.com/samchon/ttsc/packages/ttsc/internal/packageartifacts"
  "golang.org/x/sys/windows"
)

// TestPrepareSelectedPackReportsDeniedLockCreation verifies that a staging
// directory refusing new files fails preparation at once instead of waiting
// for a lock that can never settle.
//
// Windows reports both a denied create and a create over a delete-pending name
// as access denied. Only the pending deletion clears by itself. An administrator's
// process may hold the restore privilege, which Git Bash enables and its children
// inherit; it bypasses access rules, so the test turns it off for itself.
//
//  1. Deny file creation in the store's staging directory.
//  2. Prepare one pack under a context that is cancelled once the first attempt
//     began.
//  3. Require the access-denied error rather than the cancellation.
//
// @evidence contracts/testing.md#behavioral-verification Calls production pack preparation against a real store whose staging directory carries a deny-create access rule. Asserts the returned error class.
// @evidence contracts/testing.md#independent-expectations The authored access rule denies adding a file, so the lock name never exists and no deletion is pending. The preparation must therefore end with the operating system's permission error.
// @evidence contracts/testing.md#distinguishing-cases A denied create with no lock name present contrasts with TestAccountArtifactStoreDeletePending, where access denial comes from a pending deletion that clears by itself.
// @evidence contracts/testing.md#execution-ownership This Windows Go test owns a temporary store, restores the access rule and the privilege, and starts no child or transfer.
func TestPrepareSelectedPackReportsDeniedLockCreation(t *testing.T) {
  disableRestorePrivilege(t)
  store, err := openArtifactStore(t.TempDir(), nil)
  if err != nil {
    t.Fatal(err)
  }
  defer store.close()
  staging := filepath.Join(store.path, "base", "staging")
  if err := os.MkdirAll(staging, 0700); err != nil {
    t.Fatal(err)
  }
  setDirectoryACL(t, staging, "D:P(D;;0x2;;;WD)(A;OICI;FA;;;WD)")
  t.Cleanup(func() { setDirectoryACL(t, staging, "D:P(A;OICI;FA;;;WD)") })

  // A preparation that waits looks at its context first, so a cancelled one
  // tells the refusal from the wait without a clock.
  ctx := &cancelledAfterFirstLook{Context: context.Background()}
  pack := packageartifacts.Pack{Name: "denied", SHA256: "0000000000000000000000000000000000000000000000000000000000000000"}
  if _, err = prepareSelectedPack(ctx, store, pack, nil, &preparationReceipt{}); !errors.Is(err, os.ErrPermission) {
    t.Fatalf("denied lock creation returned %v", err)
  }
}

// cancelledAfterFirstLook lets the first attempt begin and is cancelled for
// whatever follows it: a wait for the lock, or a second attempt.
type cancelledAfterFirstLook struct {
  context.Context
  looked bool
}

func (c *cancelledAfterFirstLook) Err() error {
  if c.looked {
    return context.Canceled
  }
  c.looked = true
  return nil
}

func (c *cancelledAfterFirstLook) Done() <-chan struct{} {
  done := make(chan struct{})
  close(done)
  return done
}

func setDirectoryACL(t *testing.T, directory, sddl string) {
  t.Helper()
  descriptor, err := windows.SecurityDescriptorFromString(sddl)
  if err != nil {
    t.Fatal(err)
  }
  acl, _, err := descriptor.DACL()
  if err != nil {
    t.Fatal(err)
  }
  if err := windows.SetNamedSecurityInfo(directory, windows.SE_FILE_OBJECT,
    windows.DACL_SECURITY_INFORMATION|windows.PROTECTED_DACL_SECURITY_INFORMATION,
    nil, nil, acl, nil); err != nil {
    t.Fatal(err)
  }
}

// disableRestorePrivilege makes the file system apply access rules to this
// process until the test ends.
func disableRestorePrivilege(t *testing.T) {
  t.Helper()
  var token windows.Token
  if err := windows.OpenProcessToken(windows.CurrentProcess(),
    windows.TOKEN_ADJUST_PRIVILEGES|windows.TOKEN_QUERY, &token); err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() { token.Close() })
  name, err := windows.UTF16PtrFromString("SeRestorePrivilege")
  if err != nil {
    t.Fatal(err)
  }
  disabled := windows.Tokenprivileges{PrivilegeCount: 1}
  if err := windows.LookupPrivilegeValue(nil, name, &disabled.Privileges[0].Luid); err != nil {
    t.Fatal(err)
  }
  var previous windows.Tokenprivileges
  var length uint32
  if err := windows.AdjustTokenPrivileges(token, false, &disabled,
    uint32(unsafe.Sizeof(previous)), &previous, &length); err != nil {
    t.Fatal(err)
  }
  if previous.PrivilegeCount != 0 {
    t.Cleanup(func() {
      if err := windows.AdjustTokenPrivileges(token, false, &previous, 0, nil, nil); err != nil {
        t.Error(err)
      }
    })
  }
}
