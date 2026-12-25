package compiler_test

import (
  "fmt"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationLimitsInternalBackups verifies that only a declaration
// write can need a saved internal signature (samchon/ttsc#3092).
//
//  1. Measure a repeated noEmit over one and many pending marked sources.
//  2. Check the backup set for script and declaration projects, each with an
//     additional marked declaration input.
//  3. Break and repair an internal type used by an unchanged reader, including
//     when only build information is written.
//
// @evidence contracts/testing.md#behavioral-verification The unit counts allocations in the actual resident emit and checks diagnostics and output on the project disk.
// @evidence contracts/testing.md#independent-expectations No declaration can be overwritten in a noEmit cycle. A declaration input produces no output, and a string does not satisfy the numeric reader.
// @evidence contracts/testing.md#distinguishing-cases Two project sizes expose per-file retention. Script, declaration and build information outputs have different signature needs.
// @evidence contracts/testing.md#execution-ownership Each compile uses its own in-memory disk and starts no process.
func TestResidentCompilationLimitsInternalBackups(t *testing.T) {
  const marked = "/** @internal */\nexport const value = 1;\n"
  measure := func(count int) float64 {
    project := newResidentProject(t, []string{"--noEmit"})
    project.configure(`"strict":true,"stripInternal":true`)
    for i := range count {
      project.disk.write(fmt.Sprintf("/project/src/m%d.ts", i), marked)
    }
    if result := project.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
      t.Fatalf("noEmit: %+v", result)
    }
    return testing.AllocsPerRun(10, RepeatHeldEmit(project.host))
  }
  small, large := measure(1), measure(256)
  t.Logf("noEmit allocations: %g and %g", small, large)
  if large > small {
    t.Errorf("noEmit allocations grew from %g to %g", small, large)
  }

  for _, mode := range []string{"script", "declaration", "information"} {
    t.Run(mode, func(t *testing.T) {
      project := newResidentProject(t, nil)
      options := `"strict":true,"stripInternal":true`
      if mode == "script" {
        options += `,"declaration":false`
      } else if mode == "information" {
        options += `,"incremental":true,"noEmit":true`
      }
      project.configure(options)
      project.disk.write("/project/src/input.d.ts", "/** @internal */\nexport declare const input: number;\n")
      project.disk.write("/project/src/read.ts", "import { value } from './marked'; export const read: number = value;\n")
      const source = "/project/src/marked.ts"
      project.disk.write(source, marked)
      if result := project.host.Compile(ResidentChange{}); result.Declined || result.Status != 0 {
        t.Fatalf("initial compile: %+v", result)
      }
      if mode == "information" {
        if project.disk.files[project.buildInformation()].text == "" {
          t.Fatal("missing build information")
        }
      } else {
        want := 0
        if mode == "declaration" {
          want = 1
        }
        if got := PendingInternalBackups(project.program()); got != want {
          t.Errorf("internal backups = %d, want %d", got, want)
        }
      }
      change := ResidentChange{Complete: true, Paths: []string{source}}
      project.disk.write(source, "/** @internal */\nexport const value = 'bad';\n")
      if result := project.host.Compile(change); result.Declined || !strings.Contains(result.Output, "TS2322") {
        t.Fatalf("missed error: %+v", result)
      }
      project.disk.write(source, marked)
      if result := project.host.Compile(change); result.Declined || result.Status != 0 {
        t.Errorf("repair: %+v", result)
      }
    })
  }
}
