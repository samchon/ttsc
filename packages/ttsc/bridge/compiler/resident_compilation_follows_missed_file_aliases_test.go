package compiler_test

import (
  "slices"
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
//
// @evidence contracts/testing.md#behavioral-verification Holds and Compile use the resident Program. Members and Has use the same disk with a counted list of misses.
// @evidence contracts/testing.md#independent-expectations The link names the declared target. The absent import explains TS2307. A fresh upstream command checks the recovered diagnostics and membership.
// @evidence contracts/testing.md#distinguishing-cases The alias can have a new name or share a member's basename. The sibling stays current. Only the restored alias requires a reload.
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
}
