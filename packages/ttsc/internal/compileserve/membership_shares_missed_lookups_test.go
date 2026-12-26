package compileserve

import (
  "os"
  "path/filepath"
  "sync/atomic"
  "testing"

  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  shimvfs "github.com/microsoft/typescript-go/shim/vfs"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestMembershipSharesMissedLookups verifies that one question probes an
// absent package once, however many members it names (#3133).
//
//  1. Hold two sources that share a missing package and ask about both,
//     repeating one name. Count the reads and directory observations.
//  2. Let the missing package lead to the sources and then disappear again.
//  3. Mix an unknown path with a changed source in both orders.
//
// @evidence contracts/testing.md#behavioral-verification The actual membership query compares the held files and probes the recorded miss.
// @evidence contracts/testing.md#independent-expectations The fixture owns two distinct texts, one absent package and the switch that makes it visible.
// @evidence contracts/testing.md#distinguishing-cases Equal text with and without a package link differs from a changed text beside an unknown file.
// @evidence contracts/testing.md#execution-ownership One in-process compiler value reads a test-owned directory. No process, timer or native watch starts.
func TestMembershipSharesMissedLookups(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  write := func(name, text string) string {
    file := filepath.Join(root, name)
    if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return file
  }
  if err := os.Mkdir(filepath.Join(root, "node_modules"), 0o755); err != nil {
    t.Fatal(err)
  }
  config := write("tsconfig.json", `{"compilerOptions":{"types":[],"noLib":true,"noEmit":true,"module":"esnext","moduleResolution":"bundler"},"files":["one.ts","two.ts"]}`)
  one := write("one.ts", "import 'ttsc-probe'; export const x = 1;\n")
  two := write("two.ts", "import 'ttsc-probe'; export const y = 2;\n")
  disk := &membershipDisk{
    FS:   osvfs.FS(),
    root: shimtspath.RootedDirectoryPathFromAbsolute(root),
    link: shimtspath.RootedDirectoryPathFromAbsolute(filepath.Join(root, "node_modules", "ttsc-probe")),
  }
  held := &state{compilation: shimcompiler.NewResidentCompilation(shimcompiler.ResidentCompilationOptions{
    Args:             []string{"-p", config},
    CurrentDirectory: root,
    LibraryDirectory: root,
    FS:               disk,
    Start:            command.Start,
  })}
  if result := held.compilation.Compile(shimcompiler.ResidentChange{}); result.Declined || !result.Loaded {
    t.Fatal("the initial program was not loaded")
  }
  other := filepath.Join(root, "other.ts")
  for _, linked := range []bool{false, true, false} {
    disk.linked.Store(linked)
    disk.reads.Store(0)
    disk.probes.Store(0)
    want := "same"
    if linked {
      want = "moved"
    }
    if got := held.membership([]string{one, two, one}); got != want {
      t.Errorf("linked=%v: got %s, want %s", linked, got, want)
    }
    if probes, reads := disk.probes.Load(), disk.reads.Load(); probes != 1 || reads != 2 {
      t.Errorf("membership work: %d package probes and %d reads, want 1 and 2", probes, reads)
    }
    if linked && held.membership([]string{other, one}) != "moved" {
      t.Error("an unknown path hid the package link")
    }
  }
  if got := held.membership([]string{one, other}); got != "unknown" {
    t.Errorf("equal and unknown: %s", got)
  }
  write("two.ts", "export const y = 3;\n")
  for _, paths := range [][]string{{other, two}, {two, other}} {
    if got := held.membership(paths); got != "moved" {
      t.Errorf("changed and unknown: %s", got)
    }
  }
}

type membershipDisk struct {
  shimvfs.FS
  root, link    shimtspath.RootedDirectoryPath
  linked        atomic.Bool
  probes, reads atomic.Int32
}

func (d *membershipDisk) DirectoryExists(directory shimtspath.RootedDirectoryPath) bool {
  if directory == d.link {
    d.probes.Add(1)
    return d.linked.Load()
  }
  return d.FS.DirectoryExists(directory)
}

func (d *membershipDisk) Realpath(name shimtspath.RootedPath) shimtspath.RootedPath {
  if name == d.link.AsPath() && d.linked.Load() {
    return d.root.AsPath()
  }
  return d.FS.Realpath(name)
}

func (d *membershipDisk) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  d.reads.Add(1)
  return d.FS.ReadFile(file)
}
