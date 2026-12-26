package compiler_test

import (
  "slices"
  "strconv"
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationFollowsMissedFileAliases verifies that a rewritten
// source can restore an import under a different filename (#3373).
//
//  1. Hide an import's existence answer while its target stays a member.
//  2. Restore the answer and report only the target with unchanged text.
//  3. Compare the reload and next save with fresh tsc.
//  4. Count index and batch work for duplicate and unrelated names.
//  5. Reverse the misses below an absent package and restore a file link
//     with a different name in that package (#3375).
//
// @evidence contracts/testing.md#behavioral-verification Holds and Compile use the resident Program. Members and Has use the same disk with a counted list of misses.
// @evidence contracts/testing.md#independent-expectations The link names the declared target. The absent import explains TS2307. A fresh upstream command checks the recovered diagnostics and membership.
// @evidence contracts/testing.md#distinguishing-cases The alias can have a new name or share a member's basename. A single unrelated spelling costs one leaf probe. One absent root covers thousands of names in either order. A present root still admits the restored link.
// @evidence contracts/testing.md#execution-ownership A Go unit supplies an in-memory disk and runs both compiler paths in process.
func TestResidentCompilationFollowsMissedFileAliases(t *testing.T) {
  const value = "/project/src/value.ts"
  const other = "/project/src/other.ts"
  for _, name := range []string{"alias", "value", "other"} {
    t.Run(name, func(t *testing.T) {
      p := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
      p.disk.write("/project/tsconfig.json", `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","rootDir":".","strict":true},"include":["src"]}`)
      alias := "/project/link/" + name + ".ts"
      p.disk.links = map[string]string{alias: value}
      p.disk.write("/project/link/keep.txt", "")
      p.disk.write("/project/src/reader.ts", "import { value } from '../link/"+name+"'; export const read: number = value;\n")
      p.disk.missing = alias
      if result := p.host.Compile(ResidentChange{}); result.Declined || !strings.Contains(result.Output, "TS2307") {
        t.Fatalf("hidden alias: %+v", result)
      }
      change := ResidentChange{Complete: true, Paths: []string{value}}
      if result := p.host.Compile(change); result.Loaded {
        t.Fatal("unavailable alias triggered a reload")
      }
      p.disk.missing = ""
      if member, same := p.host.Holds(value); !member || same {
        t.Fatal("restored file alias did not invalidate its member")
      }
      if member, same := p.host.Holds(other); !member || !same {
        t.Fatal("a sibling inherited the missed lookup")
      }
      if result := p.compile("restored", change); !result.Loaded || result.Status != 0 {
        t.Fatalf("restoration: %+v", result)
      }
      if result := p.compile("saved again", change); result.Loaded || result.Checked != 0 {
        t.Fatalf("repeated save: %+v", result)
      }
    })
  }

  p := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  p.compile("initial", ResidentChange{})
  const alias = "/project/link/alias.ts"
  const absent = "/project/unrelated/absent.ts"
  p.disk.links = map[string]string{alias: value}
  file := tspath.RootedFilePathFromAbsolute
  misses := MissedLookups{Files: []tspath.RootedFilePath{file(alias), file(absent), file(alias), file(absent)}}
  p.disk.asked = nil
  members := misses.Members(p.program(), p.disk)
  if !slices.Equal(p.disk.asked, []string{"ask " + alias, "resolve " + alias, "ask " + absent}) {
    t.Errorf("index probes: %v", p.disk.asked)
  }
  p.disk.asked = nil
  if members.Has(p.disk, other) || !members.Has(p.disk, value, other) || !slices.Equal(p.disk.asked, []string{"ask " + alias}) {
    t.Errorf("member probes: %v", p.disk.asked)
  }

  const root = "/deps/node_modules/a"
  named := file(root + "/src/value.ts")
  const count = 10000
  paths := make([]tspath.RootedFilePath, 0, 2*(count+1))
  paths = append(paths, named, named)
  for i := range count {
    unknown := file(root + "/src/unknown" + strconv.Itoa(i) + ".ts")
    paths = append(paths, unknown, unknown)
  }
  want := []string{"list " + root}
  for range 2 {
    p.disk.asked = nil
    members := MissedLookups{Files: paths}.Members(p.program(), p.disk)
    if !slices.Equal(p.disk.asked, want) {
      t.Errorf("absent package index: got %d probes, want one root lookup", len(p.disk.asked))
    }
    p.disk.asked = nil
    if members.Has(p.disk, other, value, value) || !slices.Equal(p.disk.asked, want) {
      t.Errorf("absent package batch: %v", p.disk.asked)
    }
    slices.Reverse(paths)
  }

  p.disk.asked = nil
  unrelated := MissedLookups{Files: paths[2:]}.Members(p.program(), p.disk)
  if !slices.Equal(p.disk.asked, want) {
    t.Errorf("unrelated package names: got %d probes, want one root lookup", len(p.disk.asked))
  }
  p.disk.asked = nil
  if unrelated.Has(p.disk, value, other) || len(p.disk.asked) != 0 {
    t.Error("unrelated package names survived into the batch")
  }
  leaf := paths[2]
  p.disk.asked = nil
  MissedLookups{Files: []tspath.RootedFilePath{leaf, leaf}}.Members(p.program(), p.disk)
  if !slices.Equal(p.disk.asked, []string{"ask " + leaf.AsString()}) {
    t.Errorf("single package name: %v", p.disk.asked)
  }
  p.disk.asked = nil
  nested := MissedLookups{
    Files:       []tspath.RootedFilePath{leaf},
    Directories: []tspath.RootedDirectoryPath{leaf.Directory()},
  }.Members(p.program(), p.disk)
  if !slices.Equal(p.disk.asked, want) {
    t.Errorf("package directory index: %v", p.disk.asked)
  }
  p.disk.asked = nil
  if nested.Has(p.disk, value, other) || !slices.Equal(p.disk.asked, want) {
    t.Errorf("package directory batch: %v", p.disk.asked)
  }
  p.disk.links = map[string]string{leaf.AsString(): value}
  for _, files := range [][]tspath.RootedFilePath{{leaf, named, leaf}, {named, leaf, leaf}} {
    p.disk.asked = nil
    members := MissedLookups{Files: files}.Members(p.program(), p.disk)
    slices.Sort(p.disk.asked)
    if !slices.Equal(p.disk.asked, []string{
      "ask " + leaf.AsString(), "ask " + named.AsString(),
      "list " + root, "list " + root + "/src",
      "resolve " + root + "/src", "resolve " + leaf.AsString(),
    }) {
      t.Errorf("restored package index: %v", p.disk.asked)
    }
    p.disk.asked = nil
    if members.Has(p.disk, other) || !members.Has(p.disk, value) || !slices.Equal(p.disk.asked, []string{"ask " + leaf.AsString()}) {
      t.Errorf("restored package link: %v", p.disk.asked)
    }
  }
}
