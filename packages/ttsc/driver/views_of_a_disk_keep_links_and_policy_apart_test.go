package driver

import (
  "os"
  "strings"
  "testing"
  "unsafe"

  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestViewsOfADiskKeepLinksAndPolicyApart verifies the answers that the
// driver's filesystem views keep about links, directories and names in another
// case.
//
// Each view stands between the compiler and the disk for a whole generation. An
// answer filed under the wrong name outlives the edit that ends it, and one that
// invents an answer never asked for proves a read that did not happen.
//
//  1. Compare two snapshots of disks that differ in their case policy alone.
//  2. Read a file through a link and share its parsed text: both names hold it.
//  3. Record the metadata of a directory, adopt a path that nobody asked about,
//     and ask for the record of a name that is no path.
//  4. Ask an overlay for the disk below it, with and without a cache between.
//
// @evidence contracts/testing.md#behavioral-verification The production views answer over disks in memory, and their records are read.
// @evidence contracts/testing.md#independent-expectations The authored disk states its links, texts and case policy.
// @evidence contracts/testing.md#distinguishing-cases Two views differ in one policy; one text has two names; one path was asked for and one was not.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over disks in memory.
func TestViewsOfADiskKeepLinksAndPolicyApart(t *testing.T) {
  t.Parallel()
  root := tspath.NormalizePath(t.TempDir())
  disk := newLinkedDisk(root)
  folding := newLinkedDisk(root)
  folding.folds = true
  held := emptySnapshot(disk, "held")
  if held.agrees(emptySnapshot(folding, "folding"), nil) || !held.agrees(emptySnapshot(disk, "same"), nil) {
    t.Error("views agree only under one case policy")
  }

  file, link := tspath.RootedFilePath(root+"/a.ts"), tspath.RootedFilePath(root+"/link.ts")
  held.ReadFile(file)
  held.ReadFile(link)
  held.Realpath(tspath.RootedPath(link))
  parsed := strings.Clone("a")
  held.shareText(string(link), "a", parsed)
  for _, name := range []tspath.RootedFilePath{file, link} {
    if text, ok := held.ReadFile(name); !ok || unsafe.StringData(text) != unsafe.StringData(parsed) {
      t.Errorf("%s holds its own copy of %q, %v", name, text, ok)
    }
  }
  held.forgetMoved(nil, emptySnapshot(disk, "next"))
  if text, ok := held.ReadFile(file); !ok || unsafe.StringData(text) != unsafe.StringData(parsed) {
    t.Errorf("nothing moved, and the text %q was read again, %v", text, ok)
  }

  // This disk has metadata only where a case states it.
  disk.times[root+"/lib"] = &compilationSnapshotInfo{Filename: "lib", Bits: os.ModeDir | 0o755}
  observed := newInputObservationFS(disk)
  if info := observed.Stat(tspath.RootedPath(root + "/lib")); info == nil || !info.IsDir() || info.Sys() != nil {
    t.Errorf("the directory answered %v", info)
  }
  if proof, failure, _ := observed.observationSnapshot(root + "/lib"); failure != "" || proof.Stat == nil || *proof.Stat != "directory" {
    t.Errorf("the directory is recorded as %+v, %q", proof, failure)
  }
  adopting := newInputObservationFS(disk)
  adopting.adopt([]string{root + "/lib", root + "/never.ts"}, observed)
  if paths := adopting.observedPaths(); len(paths) != 1 || tspath.NormalizePath(paths[0]) != root+"/lib" {
    t.Errorf("adopted %q, want the directory alone", paths)
  }
  if _, failure, entries := observed.observationSnapshot(""); failure != inputProofInvalidPath || entries {
    t.Errorf("no path is recorded as %q, %v", failure, entries)
  }

  if below, ok := NewOverlayFS(disk).disk().(linkedDisk); !ok || below.memoryFS != disk.memoryFS {
    t.Error("an overlay without a cache hides its disk")
  }
  if below, ok := NewOverlayFS(compilerFS(disk)).disk().(linkedDisk); !ok || below.memoryFS != disk.memoryFS {
    t.Error("an overlay over a cache hides the disk")
  }
}
