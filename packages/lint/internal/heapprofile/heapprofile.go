// Package heapprofile writes the heap profiles a developer or the Linux CI
// experiment asks the lint program for. It imports no part of the rule engine, so
// the unit tests of every system compile the file that is theirs.
package heapprofile

import (
  "errors"
  "fmt"
  "os"
  "os/signal"
  "path/filepath"
  "runtime"
  "runtime/pprof"
)

// Write collects garbage, so the profile holds only what is still live, and
// writes the heap profile to file. The caller closes the file.
//
// @evidence contracts/common.md#principled-implementation A collection right before the profile leaves the live objects, which is what a heap snapshot is asked for.
// @evidence contracts/common.md#clear-and-simple-design The end of a run and a requested snapshot share this one step.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The runtime's own profile is written unchanged and its error is returned.
// @evidence contracts/common.md#meaningful-documentation The comment states why garbage is collected and who closes the file.
// @evidenceExclude contracts/portability.md#os-neutral-implementation The caller opened the file; no path, signal or process is touched here.
// @evidence contracts/performance.md#efficient-algorithms One collection and one encoding of the recorded allocation sites, only when a profile was asked for.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each profile describes the heap at its own moment.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is kept, and the file belongs to the caller.
func Write(file *os.File) error {
  runtime.GC()
  return pprof.WriteHeapProfile(file)
}

// Watch lets the Linux CI experiment request a heap snapshot while check-serve
// still holds every live Program. The experiment signals only after a settled
// cycle and waits for each completed file before editing.
//
// TTSC_LINT_WATCH_HEAP_DIR names the absolute folder that receives one file for
// each snapshotRequest. Without it, for another command, or on a system without
// that signal, nothing listens and Watch returns nil. Otherwise the returned
// function ends the listening and waits for a snapshot under way.
//
// @evidence contracts/common.md#principled-implementation A signal asks a running session from outside without a channel in its protocol, and a snapshot is renamed into place whole.
// @evidence contracts/common.md#clear-and-simple-design One goroutine serves the requests in turn, and its stop function is the whole interface.
// @evidence contracts/common.md#prohibited-implementation-shortcuts A failed snapshot is reported on stderr and never replaced by an empty file.
// @evidence contracts/common.md#meaningful-documentation The prose names the variable, the signal, the refused cases and what stopping waits for.
// @evidence contracts/portability.md#os-neutral-implementation Only the signal differs between systems; its file for the others leaves it nil, and nothing listens there.
// @evidence contracts/performance.md#efficient-algorithms The goroutine sleeps until a request arrives, and each request writes one profile.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each snapshot describes the heap at its own moment.
// @evidence contracts/performance.md#bound-retention-and-release-resources The returned function releases the signal, ends the goroutine and joins it; one request at most waits.
func Watch(args []string) func() {
  dir := os.Getenv("TTSC_LINT_WATCH_HEAP_DIR")
  if snapshotRequest == nil || !filepath.IsAbs(dir) || len(args) == 0 || args[0] != "check-serve" {
    return nil
  }
  requests := make(chan os.Signal, 1)
  stop := make(chan struct{})
  done := make(chan struct{})
  signal.Notify(requests, snapshotRequest)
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
