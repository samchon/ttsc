package compiler_test

import (
  "context"
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRecoversSharedTargets verifies that reporting only
// a link finds a missed lookup even when its target is another root (#3556).
//
//  1. Load the link and its target alongside an independent copy.
//  2. Miss another file or directory spelling in the graph and config.
//  3. Restore that spelling and count probes on ordinary and resident hosts.
//  4. Recover an import and a base config through link-only notifications.
//
// @evidence contracts/testing.md#behavioral-verification Members, MembersWithConfig, Has and Recovered observe the same disk as the compiler. Holds and Compile handle the two resident edits.
// @evidence contracts/testing.md#independent-expectations Only the authored links share the target. A missing import causes TS2307 and the recovered config enables strict null checks.
// @evidence contracts/testing.md#distinguishing-cases The target itself is a root. A late package has no link at indexing. Repeated reports share probes and the independent copy never triggers recovery.
// @evidence contracts/testing.md#execution-ownership The Go unit owns its filesystem, Programs, compiler and operation log.
func TestResidentCompilationRecoversSharedTargets(t *testing.T) {
  const link = "/project/src/group/value.ts"
  const target = "/project/shared/value.ts"
  const other = "/project/src/other.ts"
  const alias = "/project/link/renamed.ts"
  for _, kind := range []string{"file", "physical", "directory", "late"} {
    t.Run(kind, func(t *testing.T) {
      p := newResidentProject(t, []string{"--noEmit"})
      disk := p.disk
      disk.write("/project/tsconfig.json", `{
        "compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler"},
        "files":["src/library.d.ts","src/group/value.ts","shared/value.ts","src/other.ts"]
      }`)
      disk.write(target, "export const value = 1;")
      disk.write(other, "export const value = 1;")
      missed := alias
      disk.links = map[string]string{link: target, alias: target}
      switch kind {
      case "physical":
        missed = target
      case "directory":
        missed = "/project/link"
        disk.links = map[string]string{"/project/src/group": "/project/shared", missed: "/project/shared"}
      case "late":
        missed = "/project/node_modules/addon"
        disk.links = map[string]string{"/project/src/group": "/project/shared"}
      }
      first := p.host.Compile(ResidentChange{})
      if first.Declined || first.Status != 0 || !slices.Contains(first.ProgramFiles, link) || !slices.Contains(first.ProgramFiles, target) {
        t.Fatalf("expected linked and physical roots: %+v", first)
      }
      held := p.program()
      host := NewCompilerHost(disk, held.Host().DefaultLibraryPath(), nil, nil, nil)
      ordinary, err := NewProgram(context.Background(), NewProgramOptions(held.CommandLine(), host, false))
      if err != nil || ordinary == nil {
        t.Fatalf("ordinary program: %v", err)
      }
      for _, program := range []*Program{ordinary, held} {
        if kind == "late" {
          delete(disk.links, missed)
        }
        disk.missing = missed
        recorder := RecordMissedLookups(disk)
        probe := "ask " + missed
        if kind == "directory" || kind == "late" {
          recorder.DirectoryExists(tspath.RootedDirectoryPathFromAbsolute(missed))
          probe = "list " + missed
        } else {
          recorder.FileExists(tspath.RootedFilePathFromAbsolute(missed))
        }
        misses := recorder.Settle()
        graph := misses.Members(program, disk)
        both := misses.MembersWithConfig(program, disk, misses)
        disk.asked = nil
        if both.Has(disk, link, link) {
          t.Error("still hidden lookup caused a reload")
        }
        if kind == "late" && !slices.Equal(disk.asked, []string{probe}) {
          t.Errorf("absent package probes: %v", disk.asked)
        }
        disk.missing = ""
        if kind == "late" {
          disk.links[missed] = "/project/shared"
        }
        disk.asked = nil
        if moved, config := both.Recovered(disk, link, link); !moved || !config {
          t.Errorf("lost config recovery through linked root for %s", missed)
        }
        want := []string{probe}
        if kind == "late" {
          want = append(want, "resolve "+missed)
        }
        if program == ordinary {
          want = append(want, "resolve "+link)
        }
        slices.Sort(want)
        slices.Sort(disk.asked)
        if !slices.Equal(disk.asked, want) {
          t.Errorf("recovery probes %v, want %v", disk.asked, want)
        }
        if moved, config := graph.Recovered(disk, link); !moved || config {
          t.Errorf("lost graph recovery through linked root for %s", missed)
        }
        if !both.Has(disk, target) || both.Has(disk, other) {
          t.Error("wrong physical root or sibling selected")
        }
      }
    })
  }

  for _, config := range []bool{false, true} {
    p := newResidentProject(t, []string{"--noEmit"})
    disk := p.disk
    reported := link
    diagnostic := "TS2307"
    if config {
      reported = "/project/src/linked.json"
      const data = "/project/shared/settings.json"
      disk.links = map[string]string{reported: data, "/project/preset": data}
      disk.missing = "/project/preset"
      disk.write(data, `{"compilerOptions":{"strictNullChecks":true}}`)
      disk.write("/project/preset.json", `{"compilerOptions":{"strictNullChecks":false}}`)
      disk.write("/project/tsconfig.json", `{"extends":"./preset","compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler","resolveJsonModule":true},"files":["src/library.d.ts","src/main.ts"]}`)
      disk.write("/project/src/main.ts", `import "./linked.json"; import "../shared/settings.json"; export const n: number = null;`)
      diagnostic = "TS2322"
    } else {
      disk.links = map[string]string{link: target, alias: target}
      disk.missing = alias
      disk.write(target, "export const value = 1;")
      disk.write("/project/link/keep.txt", "")
      disk.write("/project/tsconfig.json", `{"compilerOptions":{"noLib":true,"types":[],"module":"esnext","moduleResolution":"bundler"},"files":["src/library.d.ts","src/main.ts","src/group/value.ts","shared/value.ts"]}`)
      disk.write("/project/src/main.ts", `import { value } from "../link/renamed"; export const n = value;`)
    }
    first := p.host.Compile(ResidentChange{})
    if first.Declined || !slices.Contains(first.ProgramFiles, reported) || strings.Contains(first.Output, diagnostic) == config {
      t.Fatalf("hidden lookup: %+v", first)
    }
    disk.missing = ""
    if member, same := p.host.Holds(reported); !member || same {
      t.Errorf("missed restored lookup through %s", reported)
    }
    result := p.compile("restored", ResidentChange{Complete: true, Paths: []string{reported}})
    if !result.Loaded || strings.Contains(result.Output, diagnostic) != config {
      t.Errorf("wrong recovery for %s: %+v", reported, result)
    }
  }
}
