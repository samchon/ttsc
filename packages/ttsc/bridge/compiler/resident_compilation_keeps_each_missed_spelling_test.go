package compiler_test

import (
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationKeepsEachMissedSpelling verifies that either package
// link can restore a missed lookup for one program member (samchon/ttsc#3103).
//
//  1. Index file and directory misses through two links in both orders.
//  2. Make each link the only one that answers and check the shared member.
//  3. Remove both links and count probes for repeated misses and siblings.
//  4. Record one absent package through a file and its directory.
//
// @evidence contracts/testing.md#behavioral-verification Members resolves the links against a held program. Has queries the current disk for each batch.
// @evidence contracts/testing.md#independent-expectations Both links lead to the source tree. A file miss concerns only its file and a directory miss concerns both siblings.
// @evidence contracts/testing.md#distinguishing-cases Either spelling alone can answer in either order. Neither can answer after removal.
// @evidence contracts/testing.md#execution-ownership The program, link table and operation log belong to one in-memory fixture.
func TestResidentCompilationKeepsEachMissedSpelling(t *testing.T) {
  p := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  if result := p.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
    t.Fatalf("initial compile: %+v", result)
  }
  const a = "/deps/node_modules/a"
  const b = "/deps/node_modules/b"
  const value = tspath.PathKey("/project/src/value.ts")
  const sibling = tspath.PathKey("/project/src/other.ts")
  file := tspath.RootedFilePathFromAbsolute
  dir := tspath.RootedDirectoryPathFromAbsolute
  disk := p.disk
  for _, order := range [][2]string{{a, b}, {b, a}} {
    first, last := order[0]+"/src", order[1]+"/src"
    disk.links = map[string]string{a: "/project", b: "/project"}
    files := MissedLookups{Files: []tspath.RootedFilePath{file(first + "/value.ts"), file(first + "/value.ts"), file(last + "/value.ts")}}
    dirs := MissedLookups{Directories: []tspath.RootedDirectoryPath{dir(first), dir(first), dir(last)}}
    byFile := files.Members(p.program(), disk)
    byDir := dirs.Members(p.program(), disk)
    for _, link := range order {
      disk.links = map[string]string{link: "/project"}
      if !byFile.Has(disk, value) || byFile.Has(disk, sibling) {
        t.Errorf("lost file spelling %s in %v", link, order)
      }
      if !byDir.Has(disk, value) || !byDir.Has(disk, sibling) {
        t.Errorf("lost directory spelling %s in %v", link, order)
      }
    }
    disk.links, disk.asked = nil, nil
    if byFile.Has(disk, value) || byDir.Has(disk, sibling, value) {
      t.Error("a missing link answered")
    }
    slices.Sort(disk.asked)
    want := []string{"ask " + a + "/src/value.ts", "ask " + b + "/src/value.ts", "list " + a + "/src", "list " + b + "/src"}
    if !slices.Equal(disk.asked, want) {
      t.Errorf("probes %v, want %v", disk.asked, want)
    }
  }
  both := MissedLookups{Files: []tspath.RootedFilePath{file(a + "/src/value.ts")}, Directories: []tspath.RootedDirectoryPath{dir(a)}}
  absent := both.Members(p.program(), disk)
  disk.asked = nil
  if absent.Has(disk, value, sibling) || !slices.Equal(disk.asked, []string{"list " + a}) {
    t.Errorf("repeated absent package lookup: %v", disk.asked)
  }
}
