//go:build !windows

package main

import (
  "errors"
  "os"
  "syscall"
)

// lockPreparationGuard takes the exclusive lock of an open guard, or returns
// errPreparationHeld at once. The kernel frees it with the last descriptor.
func lockPreparationGuard(file *os.File) error {
  for {
    err := syscall.Flock(int(file.Fd()), syscall.LOCK_EX|syscall.LOCK_NB)
    if errors.Is(err, syscall.EINTR) {
      continue
    }
    if errors.Is(err, syscall.EWOULDBLOCK) {
      return errPreparationHeld
    }
    return err
  }
}
