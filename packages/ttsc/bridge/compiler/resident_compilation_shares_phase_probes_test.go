package compiler_test

import (
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationSharesPhaseProbes verifies that config and graph
// misses share disk questions without losing the kind of reload (#3418).
//
//  1. Index one file link and one directory missed by both phases.
//  2. Count the load and batch probes before and after each name returns.
//  3. Restore a package whose missing folder and files belong to different phases.
//  4. Reverse the roles and check which edits require a new config.
//
// @evidence contracts/testing.md#behavioral-verification The resident Program and both sets of misses use the same in-memory filesystem. Its operation log counts the real probes.
// @evidence contracts/testing.md#independent-expectations A repeated spelling needs only one disk answer. The authored links identify the member. A changed config input takes precedence over a graph change.
// @evidence contracts/testing.md#distinguishing-cases Missing, restored and removed names span both phases. A returned folder can cover a different member from the file the config tried.
// @evidence contracts/testing.md#execution-ownership This Go unit owns the compiler, filesystem and log. No process or native link is used.
func TestResidentCompilationSharesPhaseProbes(t *testing.T) {
  p := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  if result := p.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
    t.Fatalf("initial compile: %+v", result)
  }
  disk := p.disk
  const value = tspath.PathKey("/project/src/value.ts")
  const other = tspath.PathKey("/project/src/other.ts")
  index := func(graph, config MissedLookups) func(bool, bool, ...tspath.PathKey) {
    disk.asked = nil
    modules, options := graph.MembersWithConfig(p.program(), disk, config)
    return func(moved, reparse bool, keys ...tspath.PathKey) {
      t.Helper()
      disk.asked = nil
      reload := options.Has(disk, keys...)
      changed := reload || modules.Has(disk, keys...)
      if changed != moved || reload != reparse {
        t.Errorf("for %v got moved=%v config=%v, want %v %v", keys, changed, reload, moved, reparse)
      }
    }
  }
  probes := func(want ...string) {
    t.Helper()
    slices.Sort(disk.asked)
    slices.Sort(want)
    if !slices.Equal(disk.asked, want) {
      t.Errorf("repeated phase probes: got %v, want %v", disk.asked, want)
    }
  }
  folder := tspath.RootedDirectoryPathFromAbsolute("/project/node_modules")
  dirs := MissedLookups{Directories: []tspath.RootedDirectoryPath{folder, folder}}
  check := index(dirs, dirs)
  probes("resolve /project/node_modules")
  check(false, false, value, other)
  probes("list /project/node_modules")
  disk.links = map[string]string{folder.AsString(): "/project/src"}
  check(true, true, value)
  probes("list /project/node_modules", "resolve /project/node_modules")
  disk.links = nil
  check(false, false, other)
  probes("list /project/node_modules")

  alias := tspath.RootedFilePathFromAbsolute("/project/preset")
  disk.links = map[string]string{alias.AsString(): string(value)}
  disk.missing = alias.AsString()
  files := MissedLookups{Files: []tspath.RootedFilePath{alias, alias}}
  check = index(files, files)
  probes("ask /project/preset", "resolve /project/preset")
  check(false, false, value, other)
  probes("ask /project/preset")
  disk.missing = ""
  check(true, true, value)
  check(false, false, other)

  const root = "/deps/node_modules/pkg"
  nested := tspath.RootedDirectoryPathFromAbsolute(root + "/lib")
  file := nested.ResolveFile("value.ts")
  files = MissedLookups{Files: []tspath.RootedFilePath{file}}
  dirs = MissedLookups{Directories: []tspath.RootedDirectoryPath{nested}}
  for _, configFile := range []bool{true, false} {
    disk.links = nil
    if configFile {
      check = index(dirs, files)
    } else {
      check = index(files, dirs)
    }
    probes("list " + root)
    check(false, false, value, other)
    probes("list " + root)
    disk.links = map[string]string{nested.AsString(): "/project/src"}
    check(true, !configFile, other)
    disk.missing = file.AsString()
    check(true, !configFile, value)
    disk.missing = ""
    check(true, true, other, value)
    disk.links = nil
    check(false, false, value)
    probes("list " + root)
  }
}
