package compileserve

import (
  "io"
  "os"
  "path/filepath"
  "reflect"
  "strings"
  "sync"
  "testing"

  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestServeKeepsAReleaseOutOfARequest verifies a release and a request that
// meet take turns, since both move the one compilation, and that a release
// holds up no shutdown.
//
//  1. Let a release start while a build reads its files: the build holds the
//     compilation, answers, and the release rests what it built.
//  2. End the input while a release holds the compilation: the host ends.
//
// @evidence contracts/testing.md#behavioral-verification The host's own release starts from inside the actual build, through the disk the build reads.
// @evidence contracts/testing.md#independent-expectations The state is one value two goroutines change, so one of them has to wait; a rest that came before the build ended leaves the built Program unrested.
// @evidence contracts/testing.md#distinguishing-cases A request without the lock is found free, and a release without it finds nothing to rest yet.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project; no process starts and nothing waits for time.
func TestServeKeepsAReleaseOutOfARequest(t *testing.T) {
  root := t.TempDir()
  config := filepath.Join(root, "tsconfig.json")
  if err := os.WriteFile(config, []byte(`{"compilerOptions":{"noLib":true,"types":[],"noEmit":true},"files":["main.ts"]}`), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(root, "main.ts"), []byte("const main = 1;\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  held := &state{}
  released := make(chan struct{})
  start := sync.OnceFunc(func() {
    if held.mutex.TryLock() {
      held.mutex.Unlock()
      t.Error("the build leaves the compilation to a release")
    }
    go func() {
      held.rest()
      close(released)
    }()
  })
  held.options = shimcompiler.ResidentCompilationOptions{
    Args:             []string{"-p", config},
    CurrentDirectory: root,
    LibraryDirectory: root,
    FS:               readingDisk{FS: osvfs.FS(), read: start},
    Start:            command.Start,
  }
  // The request loop rests a loaded Program by itself, so only the handler runs.
  if answer := held.handle("{}", io.Discard); answer.Declined {
    t.Fatalf("the build: %+v", answer)
  }
  <-released
  if !heldField(held, "rested", reflect.Value.Bool) {
    t.Error("the release did not wait for the build")
  }

  held.mutex.Lock()
  defer held.mutex.Unlock()
  if code := serve(held, strings.NewReader(""), io.Discard, io.Discard); code != 0 {
    t.Errorf("the end of the input: %d", code)
  }
}

// readingDisk tells of each file before it is read.
type readingDisk struct {
  shimvfs.FS
  read func()
}

func (d readingDisk) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  d.read()
  return d.FS.ReadFile(file)
}
