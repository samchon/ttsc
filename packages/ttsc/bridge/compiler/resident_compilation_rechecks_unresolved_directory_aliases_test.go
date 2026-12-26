package compiler_test

import (
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRechecksUnresolvedDirectoryAliases verifies that a
// directory whose target was unavailable at load can reach a member later (#3229).
//
//  1. Miss a directory twice and miss a file below it in a separate load.
//  2. Ask for both siblings while the directory is missing and after it
//     returns pointing elsewhere.
//  3. Restore the link to the siblings. Distinguish a directory miss from a
//     file miss and check the number of probes for a repeated report.
//  4. Restore a missing package with a link below its ordinary root. Check
//     the nested misses and remove the package again.
//
// @evidence contracts/testing.md#behavioral-verification The recorder, member index and batch query use the same in-memory disk as the Program.
// @evidence contracts/testing.md#independent-expectations An absent alias has no target. Its eventual destination controls which members it can reach.
// @evidence contracts/testing.md#distinguishing-cases The link is outside a package or below a present or absent package. An unrelated tree has the same filenames. One root probe covers every nested miss while the package is absent.
// @evidence contracts/testing.md#execution-ownership The fixture provides the disk, aliases and operation log. No process or native link is needed.
func TestResidentCompilationRechecksUnresolvedDirectoryAliases(t *testing.T) {
  p := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  if result := p.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
    t.Fatalf("initial compile: %+v", result)
  }
  const value = tspath.PathKey("/project/src/value.ts")
  const other = tspath.PathKey("/project/src/other.ts")
  disk := p.disk
  disk.write("/project/node_modules/pkg/package.json", "{}")
  disk.write("/elsewhere/value.ts", "export {};")
  disk.write("/elsewhere/other.ts", "export {};")
  for _, alias := range []string{"/project/linked", "/project/node_modules/pkg/lib"} {
    disk.links = nil
    directory := tspath.RootedDirectoryPathFromAbsolute(alias)
    file := directory.ResolveFile("value.ts")
    recorder := RecordMissedLookups(disk)
    if recorder.DirectoryExists(directory) || recorder.DirectoryExists(directory) || disk.Realpath(directory.AsPath()) != directory.AsPath() {
      t.Fatal("the missing alias already resolved")
    }
    directories := recorder.Settle().Members(p.program(), disk)
    recorder = RecordMissedLookups(disk)
    if recorder.FileExists(file) || recorder.FileExists(file) {
      t.Fatal("the missing alias already supplied a file")
    }
    files := recorder.Settle().Members(p.program(), disk)
    disk.asked = nil
    if directories.Has(disk, value, other, value) || !slices.Equal(disk.asked, []string{"list " + alias}) {
      t.Errorf("absent directory probes for %s: %v", alias, disk.asked)
    }
    disk.links = map[string]string{alias: "/elsewhere"}
    if directories.Has(disk, value, other) || files.Has(disk, value) {
      t.Errorf("unrelated target invalidated members for %s", alias)
    }
    disk.links[alias] = "/project/src"
    disk.asked = nil
    if !directories.Has(disk, other, value, other) || !slices.Equal(disk.asked, []string{"list " + alias, "resolve " + alias}) {
      t.Errorf("missed directory returned without invalidation for %s: %v", alias, disk.asked)
    }
    disk.missing = file.AsString()
    if files.Has(disk, value) {
      t.Errorf("a file still absent behind %s was reported", alias)
    }
    disk.missing = ""
    if files.Has(disk, other) || !files.Has(disk, value) {
      t.Errorf("file miss selected the wrong members for %s", alias)
    }
  }

  disk.links = nil
  local := tspath.RootedDirectoryPathFromAbsolute("/project/linked")
  nested := tspath.RootedDirectoryPathFromAbsolute("/project/node_modules/pkg/lib")
  both := MissedLookups{
    Directories: []tspath.RootedDirectoryPath{local, nested, local},
    Files:       []tspath.RootedFilePath{local.ResolveFile("value.ts")},
  }.Members(p.program(), disk)
  disk.links = map[string]string{local.AsString(): "/elsewhere", nested.AsString(): "/elsewhere"}
  disk.asked = nil
  if both.Has(disk, value, other, value) || len(disk.asked) != 4 {
    t.Errorf("two unrelated directories need one probe and resolution each: %v", disk.asked)
  }
  disk.links[local.AsString()] = "/project/src"
  if !both.Has(disk, other, other) {
    t.Error("a specific file miss hid the directory miss")
  }

  disk.links = nil
  root := tspath.RootedDirectoryPathFromAbsolute("/deps/node_modules/a")
  alias := tspath.RootedDirectoryPathFromAbsolute("/deps/node_modules/a/src")
  file := alias.ResolveFile("value.ts")
  files := MissedLookups{Files: []tspath.RootedFilePath{file, file}}.Members(p.program(), disk)
  directories := MissedLookups{
    Directories: []tspath.RootedDirectoryPath{root, alias, alias},
    Files:       []tspath.RootedFilePath{file},
  }.Members(p.program(), disk)
  absent := func() {
    t.Helper()
    for _, misses := range []MissedMembers{files, directories} {
      disk.asked = nil
      if misses.Has(disk, value, other, value) || !slices.Equal(disk.asked, []string{"list " + root.AsString()}) {
        t.Errorf("absent package probes: %v", disk.asked)
      }
    }
  }
  absent()
  disk.links = map[string]string{alias.AsString(): "/elsewhere"}
  if files.Has(disk, value) || directories.Has(disk, value, other) {
    t.Error("an unrelated link in a restored package invalidated members")
  }
  disk.links[alias.AsString()] = "/project/src"
  if !directories.Has(disk, other, other) {
    t.Error("restored package hid a missed directory link")
  }
  disk.asked = nil
  want := []string{"list " + root.AsString(), "list " + alias.AsString(), "resolve " + alias.AsString(), "ask " + file.AsString()}
  if !files.Has(disk, other, value, value) || !slices.Equal(disk.asked, want) {
    t.Errorf("restored package hid a missed file: %v", disk.asked)
  }
  if files.Has(disk, other) {
    t.Error("a missed file in a restored package included its sibling")
  }
  disk.links = nil
  absent()
}
