package main

import (
  "errors"
  "fmt"
  "os"
  "os/signal"
  "path/filepath"
  "syscall"
)

// startWatchHeapProfiles lets the Linux CI experiment request a heap snapshot
// while check-serve still holds every live Program. The experiment signals
// only after a settled cycle and waits for each completed file before editing.
func startWatchHeapProfiles(args []string) func() {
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
        if err := publishWatchHeapProfile(dir, name); err != nil {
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

func publishWatchHeapProfile(dir, name string) error {
  file, err := os.CreateTemp(dir, ".heap-*")
  if err != nil {
    return err
  }
  defer os.Remove(file.Name())
  if err := errors.Join(writeHeapProfile(file), file.Close()); err != nil {
    return err
  }
  return os.Rename(file.Name(), name)
}
