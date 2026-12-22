package heapprofile

import (
  "errors"
  "fmt"
  "os"
  "os/signal"
  "path/filepath"
  "syscall"
)

// Watch lets the Linux CI experiment request a heap snapshot while check-serve
// still holds every live Program. The experiment signals only after a settled
// cycle and waits for each completed file before editing.
//
// TTSC_LINT_WATCH_HEAP_DIR names the absolute folder that receives one file for
// each SIGUSR1. Without it, or for another command, nothing listens and Watch
// returns nil. Otherwise the returned function ends the listening and waits for a
// snapshot under way.
//
// @evidence contracts/common.md#principled-implementation A signal asks a running session from outside without a channel in its protocol, and a snapshot is renamed into place whole.
// @evidence contracts/common.md#clear-and-simple-design One goroutine serves the requests in turn, and its stop function is the whole interface.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed snapshot is reported on stderr and never replaced by an empty file.
// @evidence contracts/common.md#meaningful-documentation The prose names the variable, the signal, the refused cases and what stopping waits for.
// @evidence contracts/portability.md#os-neutral-implementation SIGUSR1 exists only on POSIX systems and the experiment runs on Linux; the file of the other systems answers the same call with nil.
// @evidence contracts/performance.md#efficient-algorithms The goroutine sleeps until a request arrives, and each request writes one profile.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each snapshot describes the heap at its own moment.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned function releases the signal, ends the goroutine and joins it; one request at most waits.
func Watch(args []string) func() {
  dir := os.Getenv("TTSC_LINT_WATCH_HEAP_DIR")
  if !filepath.IsAbs(dir) || len(args) == 0 || args[0] != "check-serve" {
    return nil
  }
  requests := make(chan os.Signal, 1)
  stop := make(chan struct{})
  done := make(chan struct{})
  signal.Notify(requests, syscall.SIGUSR1)
  go func() {
    defer close(done)
    sequence := 0
    for {
      select {
      case <-stop:
        return
      case <-requests:
        sequence++
        name := filepath.Join(dir, fmt.Sprintf("%d-%d.heap.pb.gz", os.Getpid(), sequence))
        if err := publish(dir, name); err != nil {
          fmt.Fprintf(os.Stderr, "@ttsc/lint: write watch heap profile: %v\n", err)
        }
      }
    }
  }()
  return func() {
    signal.Stop(requests)
    close(stop)
    <-done
  }
}

func publish(dir, name string) error {
  file, err := os.CreateTemp(dir, ".heap-*")
  if err != nil {
    return err
  }
  defer os.Remove(file.Name())
  if err := errors.Join(Write(file), file.Close()); err != nil {
    return err
  }
  return os.Rename(file.Name(), name)
}
