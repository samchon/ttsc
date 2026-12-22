package driver

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
  "time"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// TestCompilationSnapshotLastStageWritesNothing verifies the last stage of an
// invocation keeps its answers in memory, and that readers of different files
// do not wait for each other's disk reads.
//
// Every native stage wrote the text of all files it read to the invocation's
// document, so the next stage could reuse it. The last stage's document has no
// reader, and the disk read held the view's lock, so parse workers read one
// file at a time (samchon/ttsc#2165).
//
//  1. Read a file through a view of a new document and save: require one write
//     that holds the text. A Program that holds the view publishes one time
//     more, and closing one whose document is gone fails.
//  2. With TTSC_COMPILATION_SNAPSHOT_PUBLISH=0, read and save again: require no
//     write, unchanged document bytes, the text answered from memory and the
//     document's identifier kept.
//  3. Hold one file's disk read until another file's read has started, and
//     require both to finish.
//
// @evidence contracts/testing.md#behavioral-verification The production view reads through a real disk tree, saves to a real document, and its readers run on goroutines.
// @evidence contracts/testing.md#independent-expectations The document's authored bytes, the literal source text and the authored identifier are the oracle; the write count follows from one save.
// @evidence contracts/testing.md#distinguishing-cases A publishing stage writes once and the last stage writes nothing; a disk read held under the lock would keep the second reader from starting, which fails on the timeout.
// @evidence contracts/testing.md#execution-ownership In-package Go test over private temporary files. It starts no compiler or process.
func TestCompilationSnapshotLastStageWritesNothing(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "source.ts")
  other := filepath.Join(root, "other.ts")
  for file, text := range map[string]string{source: "export const source = 1;\n", other: "export const other = 2;\n"} {
    if err := os.WriteFile(file, []byte(text), 0600); err != nil {
      t.Fatal(err)
    }
  }
  const empty = `{"version":1,"id":"stage","reads":{},"files":{},"directories":{},"entries":{},"realpaths":{},"stats":{}}`
  document := func() string {
    t.Helper()
    file := filepath.Join(t.TempDir(), "inputs.json")
    if err := os.WriteFile(file, []byte(empty), 0600); err != nil {
      t.Fatal(err)
    }
    return file
  }
  stage := func(inner vfs.FS, file string) *compilationSnapshotFS {
    t.Helper()
    view, err := openCompilationSnapshot(inner, file)
    if err != nil {
      t.Fatal(err)
    }
    return view
  }
  read := func(file string) string {
    t.Helper()
    bytes, err := os.ReadFile(file)
    if err != nil {
      t.Fatal(err)
    }
    return string(bytes)
  }
  path := shimtspath.RootedFilePathFromAbsolute(source)

  published := document()
  view := stage(DefaultFS(), published)
  if text, ok := view.ReadFile(path); !ok || text != "export const source = 1;\n" {
    t.Fatalf("publishing read: %q %v", text, ok)
  }
  if err := view.save(); err != nil {
    t.Fatal(err)
  }
  if view.Writes() != 1 || !strings.Contains(read(published), "export const source = 1;") {
    t.Fatalf("a publishing stage wrote %d times: %s", view.Writes(), read(published))
  }

  // A Program publishes once. What it reads later belongs to no invocation.
  program := &Program{compilationSnapshot: view}
  if _, ok := view.ReadFile(shimtspath.RootedFilePathFromAbsolute(other)); !ok {
    t.Fatal("the second file was not read")
  }
  for range 2 {
    if err := program.PublishCompilationSnapshot(); err != nil {
      t.Fatal(err)
    }
    view.FileExists(shimtspath.RootedFilePathFromAbsolute(filepath.Join(root, "late.ts")))
  }
  if err := program.Close(); err != nil {
    t.Fatal(err)
  }
  if view.Writes() != 2 || program.CompilationSnapshotWrites() != 2 || !strings.Contains(read(published), "export const other = 2;") || strings.Contains(read(published), "late.ts") {
    t.Fatalf("a published Program wrote %d times: %s", view.Writes(), read(published))
  }

  // A document that cannot be written is Close's error.
  gone := document()
  view = stage(DefaultFS(), gone)
  view.ReadFile(path)
  if err := os.RemoveAll(filepath.Dir(gone)); err != nil {
    t.Fatal(err)
  }
  if err := (&Program{compilationSnapshot: view}).Close(); err == nil {
    t.Fatal("a lost publication was no error")
  }

  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "0")
  last := document()
  view = stage(DefaultFS(), last)
  if text, ok := view.ReadFile(path); !ok || text != "export const source = 1;\n" {
    t.Fatalf("last-stage read: %q %v", text, ok)
  }
  if err := view.save(); err != nil {
    t.Fatal(err)
  }
  if view.Writes() != 0 || read(last) != empty {
    t.Fatalf("the last stage wrote %d times: %s", view.Writes(), read(last))
  }
  if text, ok := view.ReadFile(path); !ok || text != "export const source = 1;\n" || view.data.ID != "stage" {
    t.Fatalf("the last stage lost its answers: %q %v %q", text, ok, view.data.ID)
  }

  inner := &heldReadFS{FS: DefaultFS(), hold: source, entered: make(chan struct{}), until: make(chan struct{}), notify: other}
  view = stage(inner, document())
  done := make(chan struct{}, 2)
  reader := func(file string) {
    view.ReadFile(shimtspath.RootedFilePathFromAbsolute(file))
    done <- struct{}{}
  }
  go reader(source)
  <-inner.entered
  go reader(other)
  for range 2 {
    select {
    case <-done:
    case <-time.After(10 * time.Second):
      t.Fatal("a held disk read kept another file's reader waiting")
    }
  }
}

// heldReadFS holds the disk read of one file, after announcing it, until the
// read of another starts.
type heldReadFS struct {
  vfs.FS
  hold, notify   string
  entered, until chan struct{}
}

func (fs *heldReadFS) ReadFile(path shimtspath.RootedFilePath) (string, bool) {
  switch filepath.Clean(string(path)) {
  case filepath.Clean(fs.hold):
    close(fs.entered)
    <-fs.until
  case filepath.Clean(fs.notify):
    close(fs.until)
  }
  return fs.FS.ReadFile(path)
}
