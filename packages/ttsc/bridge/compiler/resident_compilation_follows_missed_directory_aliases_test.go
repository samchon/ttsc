package compiler_test

import (
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationFollowsMissedDirectoryAliases verifies that restoring
// a missed alias invalidates the physical member even outside a package (#3229).
//
//  1. Load two siblings and point a local link and a nested package link at them.
//  2. Record repeated file misses and an unrelated name. Count directory probes.
//  3. Hide and restore the file, then the directory, under each alias alone.
//
// @evidence contracts/testing.md#behavioral-verification The real recorder, Members and Has use an in-memory disk shared with the compiled Program.
// @evidence contracts/testing.md#independent-expectations The authored links lead to src. A file miss affects value.ts alone. A directory miss affects both siblings.
// @evidence contracts/testing.md#distinguishing-cases Neither alias has the target's basename. One lies below an ordinary package root. Duplicate failures share a probe and unrelated file names need no directory resolution.
// @evidence contracts/testing.md#execution-ownership This Go unit owns its disk, links, operation log and compiler. It opens no native watch.
func TestResidentCompilationFollowsMissedDirectoryAliases(t *testing.T) {
  p := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  if result := p.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
    t.Fatalf("initial compile: %+v", result)
  }
  const value = tspath.PathKey("/project/src/value.ts")
  const other = tspath.PathKey("/project/src/other.ts")
  disk := p.disk
  for _, alias := range []string{"/project/linked", "/project/node_modules/pkg/lib"} {
    disk.links = map[string]string{alias: "/project/src"}
    file := tspath.RootedFilePathFromAbsolute(alias + "/value.ts")
    directory := file.Directory()
    recorder := RecordMissedLookups(disk)
    disk.missing = file.AsString()
    if recorder.FileExists(file) || recorder.FileExists(file) || recorder.FileExists(tspath.RootedFilePathFromAbsolute("/project/unrelated/absent.ts")) {
      t.Fatal("the recorder found a hidden file")
    }
    disk.asked = nil
    files := recorder.Settle().Members(p.program(), disk)
    probes := 0
    for _, action := range disk.asked {
      if action == "resolve "+alias {
        probes++
      }
    }
    if probes != 1 || slices.Contains(disk.asked, "resolve /project/unrelated") {
      t.Errorf("directory probes for %s: %v", alias, disk.asked)
    }
    disk.asked = nil
    if files.Has(disk, value, other) || !slices.Equal(disk.asked, []string{"ask " + file.AsString()}) {
      t.Errorf("hidden file probes for %s: %v", alias, disk.asked)
    }
    disk.missing = ""
    if !files.Has(disk, value) || files.Has(disk, other) {
      t.Errorf("lost restored file behind %s or included its sibling", alias)
    }
    recorder = RecordMissedLookups(disk)
    disk.missing = alias
    if recorder.DirectoryExists(directory) {
      t.Fatal("the recorder found a hidden directory")
    }
    directories := recorder.Settle().Members(p.program(), disk)
    disk.asked = nil
    if directories.Has(disk, other, value) || !slices.Equal(disk.asked, []string{"list " + alias}) {
      t.Errorf("hidden directory probes for %s: %v", alias, disk.asked)
    }
    disk.missing = ""
    if !directories.Has(disk, value) || !directories.Has(disk, other) {
      t.Errorf("lost restored directory %s", alias)
    }
  }
}
