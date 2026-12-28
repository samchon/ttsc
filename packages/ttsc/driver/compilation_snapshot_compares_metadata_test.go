package driver

import (
  "os"
  "testing"
  "time"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

type listedDisk struct {
  linkedDisk
  linksInFolder map[string]struct{}
}

func (d listedDisk) GetAccessibleEntries(folder tspath.RootedDirectoryPath) vfs.Entries {
  return vfs.Entries{Files: []string{"a.ts"}, Symlinks: d.linksInFolder}
}

// TestCompilationSnapshotComparesMetadata verifies that agreeing stages share
// the same link information and stat answers (samchon/ttsc#3150).
//
//  1. Ask two views for the same names with different link information.
//  2. Mutate a returned map and the disk's map after capture.
//  3. Compare independently captured stats with one field changed at a time.
//
// @evidence contracts/testing.md#behavioral-verification Two snapshot filesystems capture native listing and stat answers and run the stage agreement predicate.
// @evidence contracts/testing.md#independent-expectations A missing answer differs from a file. Equal instants agree across zones. An unknown set of links differs from a known empty set.
// @evidence contracts/testing.md#distinguishing-cases Equal names accompany a changed link. Missing files, changed metadata and an unasked question have separate expectations.
// @evidence contracts/testing.md#execution-ownership The unit uses private memory disks, fixed timestamps and maps owned by the test.
func TestCompilationSnapshotComparesMetadata(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  folder := tspath.RootedDirectoryPath(root)
  path := tspath.RootedPath(root + "/a.ts")
  disk := listedDisk{linkedDisk: newLinkedDisk(root), linksInFolder: map[string]struct{}{"a.ts": {}}}
  held := emptySnapshot(disk, "held")
  clear(held.GetAccessibleEntries(folder).Symlinks)
  if _, ok := held.GetAccessibleEntries(folder).Symlinks["a.ts"]; !ok {
    t.Error("caller changed the snapshot listing")
  }
  compare := func(label string, links map[string]struct{}, same bool) {
    t.Helper()
    other := disk
    other.linksInFolder = links
    next := emptySnapshot(other, "next")
    next.GetAccessibleEntries(folder)
    if held.agrees(next, nil) != same || next.agrees(held, nil) != same {
      t.Errorf("%s: link agreement should be %v", label, same)
    }
  }
  compare("same link", map[string]struct{}{"a.ts": {}}, true)
  compare("removed link", map[string]struct{}{}, false)
  clear(disk.linksInFolder)
  if _, ok := held.GetAccessibleEntries(folder).Symlinks["a.ts"]; !ok {
    t.Error("provider changed the snapshot listing")
  }
  held = emptySnapshot(disk, "empty")
  held.GetAccessibleEntries(folder)
  compare("unknown links", nil, false)
  compare("no links", map[string]struct{}{}, true)

  original := compilationSnapshotInfo{Filename: "a.ts", Length: 1, Bits: 0o644, Modified: time.Unix(100, 5).UTC()}
  disk.times[string(path)] = &original
  held.Stat(path)
  inputs := inputledger.New(held)
  inputs.Stat(path)
  if !held.agrees(emptySnapshot(disk, "silent"), nil) {
    t.Error("unasked stat rejected")
  }
  check := func(label string, value *compilationSnapshotInfo, same bool) {
    t.Helper()
    disk.times[string(path)] = value
    next := emptySnapshot(disk, "stat")
    next.Stat(path)
    if held.agrees(next, nil) != same || next.agrees(held, nil) != same || inputsMatchSnapshot(inputs, next) != same {
      t.Errorf("%s: stat agreement should be %v", label, same)
    }
  }
  check("removed", nil, false)
  for _, change := range []struct {
    label string
    edit  func(*compilationSnapshotInfo)
    same  bool
  }{
    {"zone", func(i *compilationSnapshotInfo) { i.Modified = i.Modified.In(time.FixedZone("east", 3600)) }, true},
    {"name", func(i *compilationSnapshotInfo) { i.Filename = "A.ts" }, false},
    {"size", func(i *compilationSnapshotInfo) { i.Length++ }, false},
    {"mode", func(i *compilationSnapshotInfo) { i.Bits |= os.ModeDir }, false},
    {"time", func(i *compilationSnapshotInfo) { i.Modified = i.Modified.Add(time.Nanosecond) }, false},
  } {
    value := original
    change.edit(&value)
    check(change.label, &value, change.same)
  }
  disk.times[string(path)] = &original
  clear(held.data.Stats)
  if inputsMatchSnapshot(inputs, emptySnapshot(disk, "fresh")) || len(held.data.Stats) != 0 {
    t.Error("a forgotten stat was reconstructed from the current disk")
  }
}
