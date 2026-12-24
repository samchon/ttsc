package main

import (
  "errors"
  "os"

  "golang.org/x/sys/windows"
)

// lockPreparationGuard takes the exclusive lock of an open guard, or returns
// errPreparationHeld at once. Windows frees it with the handle.
func lockPreparationGuard(file *os.File) error {
  err := windows.LockFileEx(windows.Handle(file.Fd()),
    windows.LOCKFILE_EXCLUSIVE_LOCK|windows.LOCKFILE_FAIL_IMMEDIATELY,
    0, 1, 0, &windows.Overlapped{})
  if errors.Is(err, windows.ERROR_LOCK_VIOLATION) || errors.Is(err, windows.ERROR_IO_PENDING) {
    return errPreparationHeld
  }
  return err
}
