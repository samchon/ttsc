package driver

import (
  "encoding/json"
  "strings"
  "sync/atomic"
  "testing"
  "time"

  "github.com/microsoft/typescript-go/shim/bundled"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// meetingDisk lets a request return only when another one is in the disk too.
type meetingDisk struct {
  linkedDisk
  met   chan struct{}
  alone *atomic.Int32
}

func (d meetingDisk) meet() {
  select {
  case d.met <- struct{}{}:
  case <-d.met:
  case <-time.After(10 * time.Second):
    d.alone.Add(1)
  }
}

func (d meetingDisk) FileExists(path shimtspath.RootedFilePath) bool {
  d.meet()
  return d.linkedDisk.FileExists(path)
}

func (d meetingDisk) DirectoryExists(path shimtspath.RootedDirectoryPath) bool {
  d.meet()
  return d.linkedDisk.DirectoryExists(path)
}

func (d meetingDisk) GetAccessibleEntries(path shimtspath.RootedDirectoryPath) vfs.Entries {
  d.meet()
  return d.linkedDisk.GetAccessibleEntries(path)
}

func (d meetingDisk) Realpath(path shimtspath.RootedPath) shimtspath.RootedPath {
  d.meet()
  return d.linkedDisk.Realpath(path)
}

func (d meetingDisk) Stat(path shimtspath.RootedPath) vfs.FileInfo {
  d.meet()
  return d.linkedDisk.Stat(path)
}

// TestCompilationSnapshotAsksTheDiskWithoutWaiting verifies that lookups of one
// stage reach the disk side by side, and that its document holds disk answers
// only.
//
// The compiler loads files and resolves imports on several goroutines. A lookup
// that held the view's lock made all others wait for the disk, and the text of
// every bundled library went through the document (samchon/ttsc#2783).
//
//  1. Ask each kind of lookup about two paths at once, over a disk that answers
//     one request only while another is in it: every pair returns.
//  2. Change the disk and ask again: the recorded answers stand.
//  3. Read, probe and list the bundled libraries: they answer, and the document
//     names none.
//
// @evidence contracts/testing.md#behavioral-verification The production view is asked from goroutines over a disk in memory, and its answers are encoded as its document is.
// @evidence contracts/testing.md#independent-expectations Two requests can meet in the disk only if neither waits for the view, and the authored change would give other answers.
// @evidence contracts/testing.md#distinguishing-cases Each of the five lookups is its own pair, and disk answers stand beside embedded ones.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; it waits for no time unless it fails and starts no process.
func TestCompilationSnapshotAsksTheDiskWithoutWaiting(t *testing.T) {
  t.Parallel()
  root := shimtspath.NormalizePath(t.TempDir())
  disk := meetingDisk{linkedDisk: newLinkedDisk(root), met: make(chan struct{}), alone: new(atomic.Int32)}
  view := emptySnapshot(bundled.WrapFS(disk), "stage")
  // The paths are absent, so no lookup asks a second question of its own.
  lookups := map[string]func(path string) bool{
    "FileExists": func(path string) bool { return view.FileExists(shimtspath.RootedFilePath(path)) },
    "DirectoryExists": func(path string) bool {
      return view.DirectoryExists(shimtspath.RootedDirectoryPath(path))
    },
    "GetAccessibleEntries": func(path string) bool {
      return len(view.GetAccessibleEntries(shimtspath.RootedDirectoryPath(path)).Files) != 0
    },
    "Realpath": func(path string) bool { return string(view.Realpath(shimtspath.RootedPath(path))) != path },
    "Stat":     func(path string) bool { return view.Stat(shimtspath.RootedPath(path)) != nil },
  }
  for _, round := range []string{"the first answer", "the recorded answer"} {
    for name, lookup := range lookups {
      answers := make(chan bool, 2)
      for _, path := range []string{root + "/first", root + "/second"} {
        go func() { answers <- lookup(path) }()
      }
      if first, second := <-answers, <-answers; first || second {
        t.Errorf("%s: %s found an absent path", round, name)
      }
      if alone := disk.alone.Swap(0); alone != 0 {
        t.Errorf("%s: %d requests of %s were alone in the disk", round, alone, name)
      }
    }
    for _, path := range []string{root + "/first", root + "/second"} {
      disk.files[path], disk.files[path+"/nested.ts"] = "", ""
      disk.links[path] = root + "/a.ts"
      disk.times[path] = &compilationSnapshotInfo{Filename: "now"}
    }
  }

  libraries := bundled.LibPath()
  library := shimtspath.RootedFilePath(string(libraries) + "/lib.es5.d.ts")
  text, ok := view.ReadFile(library)
  if !ok || text == "" || !view.FileExists(library) || !view.DirectoryExists(libraries) ||
    view.Realpath(shimtspath.RootedPath(library)) != shimtspath.RootedPath(library) ||
    view.Stat(shimtspath.RootedPath(library)) == nil || len(view.GetAccessibleEntries(libraries).Files) == 0 {
    t.Errorf("the bundled library of %d bytes, found=%t, is incomplete", len(text), ok)
  }
  document, err := json.Marshal(view.data)
  if err != nil {
    t.Fatal(err)
  }
  if held := string(document); strings.Contains(held, "bundled:") || !strings.Contains(held, "/first") {
    t.Errorf("the document holds %s", held)
  }
}
