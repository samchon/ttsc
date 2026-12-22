package heapprofile

import (
  "bytes"
  "fmt"
  "os"
  "path/filepath"
  "syscall"
  "testing"
  "time"
)

// TestWatchWritesOneWholeProfilePerRequest verifies each request leaves one
// complete heap profile under its own name.
//
// The experiment takes a file for finished as soon as its name appears, so a
// file still being written must not carry that name.
//
//  1. Listen, and signal this process twice, the second time after the first
//     profile appeared.
//  2. Read each profile, and look for files left beside them.
//
// @evidence contracts/testing.md#behavioral-verification A real signal reaches the production goroutine, and the files are read back from the folder.
// @evidence contracts/testing.md#independent-expectations The names follow from the process and the order; a profile is known by the magic number of gzip.
// @evidence contracts/testing.md#distinguishing-cases A first and a second request, and no temporary file afterwards.
// @evidence contracts/testing.md#execution-ownership One in-process unit that signals only itself, while its own listener is installed.
func TestWatchWritesOneWholeProfilePerRequest(t *testing.T) {
  dir := t.TempDir()
  t.Setenv("TTSC_LINT_WATCH_HEAP_DIR", dir)
  stop := Watch([]string{"check-serve"})
  if stop == nil {
    t.Fatal("nothing listens")
  }
  stopped := false
  defer func() {
    if !stopped {
      stop()
    }
  }()
  for request := 1; request <= 2; request++ {
    if err := syscall.Kill(os.Getpid(), syscall.SIGUSR1); err != nil {
      t.Fatal(err)
    }
    file := filepath.Join(dir, fmt.Sprintf("%d-%d.heap.pb.gz", os.Getpid(), request))
    var profile []byte
    for deadline := time.Now().Add(30 * time.Second); ; time.Sleep(time.Millisecond) {
      var err error
      if profile, err = os.ReadFile(file); err == nil {
        break
      }
      if !os.IsNotExist(err) || time.Now().After(deadline) {
        t.Fatalf("request %d: %v", request, err)
      }
    }
    if !bytes.HasPrefix(profile, []byte{0x1f, 0x8b}) {
      t.Errorf("request %d wrote no gzip file: %d bytes", request, len(profile))
    }
  }
  stop()
  stopped = true
  entries, err := os.ReadDir(dir)
  if err != nil {
    t.Fatal(err)
  }
  if len(entries) != 2 {
    t.Errorf("the folder holds %v", entries)
  }
}
