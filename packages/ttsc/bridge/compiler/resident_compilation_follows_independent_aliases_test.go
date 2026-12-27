package compiler_test

import (
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationFollowsIndependentAliases verifies that a missed
// lookup and a source may reach one external file independently (#3485).
//
//  1. Load only the logical root and an independent sibling.
//  2. Hide a file or directory reached through a separate link.
//  3. Restore the missed spelling and ask which member needs a reload.
//  4. Repeat with an unresolved import and compare recovery with fresh tsc.
//
// @evidence contracts/testing.md#behavioral-verification The recorder and both recovery APIs use a real Program and its filesystem.
// @evidence contracts/testing.md#independent-expectations Both authored links share the external target. The sibling has equal bytes and no link.
// @evidence contracts/testing.md#distinguishing-cases A renamed file and a linked directory both require recovery only after the original question succeeds. Config misses outrank graph misses.
// @evidence contracts/testing.md#execution-ownership The test owns the in-memory disk and compiler and needs no native links.
func TestResidentCompilationFollowsIndependentAliases(t *testing.T) {
  const root = "/project/src/group/value.ts"
  const other = "/project/src/other.ts"
  const target = "/shared/actual.ts"
  for _, directory := range []bool{false, true} {
    p := newResidentProject(t, []string{"--noEmit"})
    p.disk.write("/project/tsconfig.json", `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler"},"files":["src/library.d.ts","src/group/value.ts","src/other.ts"]}`)
    alias := "/project/link/other-name.ts"
    p.disk.links = map[string]string{root: target, alias: target}
    if directory {
      alias = "/project/link"
      p.disk.links = map[string]string{"/project/src/group": "/shared", alias: "/shared"}
    }
    p.disk.write(root, "export const value = 1;")
    p.disk.write(other, "export const value = 1;")
    if result := p.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 || !slices.Contains(result.ProgramFiles, root) || slices.Contains(result.ProgramFiles, target) {
      t.Fatalf("expected only logical roots: %+v", result)
    }
    p.disk.missing = alias
    recorder := RecordMissedLookups(p.disk)
    if directory {
      recorder.DirectoryExists(tspath.RootedDirectoryPathFromAbsolute(alias))
    } else {
      recorder.FileExists(tspath.RootedFilePathFromAbsolute(alias))
    }
    misses := recorder.Settle()
    members := misses.MembersWithConfig(p.program(), p.disk, misses)
    if members.Has(p.disk, root) {
      t.Fatal("the second spelling is still hidden")
    }
    p.disk.missing = ""
    if moved, config := members.Recovered(p.disk, other, root); !moved || !config {
      t.Errorf("lost the independent source alias for %s", alias)
    }
    if members.Has(p.disk, other) {
      t.Error("independent copy inherited the missed lookup")
    }
    if !directory {
      p.disk.write("/project/tsconfig.json", `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler"},"files":["src/library.d.ts","src/group/value.ts","src/other.ts","src/main.ts"]}`)
      p.disk.write("/project/link/keep.txt", "")
      p.disk.write("/project/src/main.ts", "import { value } from '../link/other-name'; export const n: number = value;")
      p.disk.missing = alias
      if result := p.host.Compile(ResidentChange{}); !strings.Contains(result.Output, "TS2307") {
        t.Fatalf("expected a missing import: %+v", result)
      }
      p.disk.missing = ""
      if known, same := p.host.Holds(root); !known || same {
        t.Error("restored import left the linked member current")
      }
      if result := p.compile("restored", ResidentChange{Complete: true, Paths: []string{root}}); !result.Loaded || result.Status != 0 {
        t.Errorf("restored import: %+v", result)
      }
    }
  }
}
