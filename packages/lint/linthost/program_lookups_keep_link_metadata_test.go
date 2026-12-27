package linthost

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

type membershipListing struct {
  vfs.FS
  links map[string]struct{}
  calls int
}

func (d *membershipListing) GetAccessibleEntries(tspath.RootedDirectoryPath) vfs.Entries {
  d.calls++
  return vfs.Entries{Directories: []string{"src", "lib"}, Files: []string{"a.ts"}, Symlinks: d.links}
}

// TestProgramLookupsKeepLinkMetadata verifies that changing only the link
// set invalidates the affected directory lookup (#3160).
//
//  1. Record a directory with a linked child and mutate the returned map.
//  2. Merge the observation and compare identical names with different
//     kinds, including unavailable link information.
//  3. Record a known empty set and exclude an unrelated directory.
//
// @evidence contracts/testing.md#behavioral-verification The resident lookup recorder, generation merge and change check consume the same directory entry shape as the compiler.
// @evidence contracts/testing.md#independent-expectations The fixture keeps all names fixed. Only the supplied link set or its availability changes.
// @evidence contracts/testing.md#distinguishing-cases A changed map after capture must leave the original answer intact. An unknown set differs from an observed empty set.
// @evidence contracts/testing.md#execution-ownership The memory filesystem counts directory questions without touching system paths.
func TestProgramLookupsKeepLinkMetadata(t *testing.T) {
  directory := tspath.RootedDirectoryPathFromAbsolute(memoryProjectRoot(t))
  disk := &membershipListing{links: map[string]struct{}{"src": {}}}
  captured := newProgramLookups(disk)
  clear(captured.GetAccessibleEntries(directory).Symlinks)
  held := newProgramLookups(disk)
  held.merge(captured)
  check := func(label string, links map[string]struct{}, want bool) {
    t.Helper()
    disk.links, disk.calls = links, 0
    moved := held.moved(disk, func(path string) bool { return path == string(directory) })
    if moved != want || disk.calls != 1 {
      t.Errorf("%s moved=%v want=%v directory reads=%d", label, moved, want, disk.calls)
    }
  }
  check("original link", map[string]struct{}{"src": {}}, false)
  check("removed link", map[string]struct{}{}, true)
  check("different link", map[string]struct{}{"lib": {}}, true)
  check("linked file", map[string]struct{}{"src": {}, "a.ts": {}}, true)
  disk.links = map[string]struct{}{}
  held.GetAccessibleEntries(directory)
  check("empty links", map[string]struct{}{}, false)
  check("unknown links", nil, true)
  held.GetAccessibleEntries(directory)
  check("still unknown", nil, false)
  check("known links", map[string]struct{}{}, true)
  disk.calls = 0
  if held.moved(disk, func(string) bool { return false }) || disk.calls != 0 {
    t.Error("compared an unrelated directory")
  }
}
