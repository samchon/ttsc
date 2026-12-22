package sourceprocess

import (
  "errors"
  "syscall"
)

// awaitExitEvent waits for the exit event of a child. next blocks for one answer
// of the system: how many events it holds, the failure the event itself reports,
// and the error of the call. An interrupted or empty answer says nothing about
// the child.
func awaitExitEvent(next func() (count int, failure, err error)) error {
  for {
    count, failure, err := next()
    if errors.Is(err, syscall.EINTR) {
      continue
    }
    if err != nil {
      return err
    }
    if count > 0 {
      return failure
    }
  }
}

// exitRegistrationError reads the error of registering for a child's exit. ESRCH
// means that the unreaped child has already exited.
func exitRegistrationError(err error) error {
  if errors.Is(err, syscall.ESRCH) {
    return nil
  }
  return err
}

// reapExited collects exited children until none is left. wait does not block
// and returns zero while the remaining children still run.
func reapExited(wait func() (pid int, err error)) error {
  for {
    pid, err := wait()
    if errors.Is(err, syscall.EINTR) {
      continue
    }
    if errors.Is(err, syscall.ECHILD) {
      return nil
    }
    if err != nil {
      return err
    }
    if pid == 0 {
      return nil
    }
  }
}
