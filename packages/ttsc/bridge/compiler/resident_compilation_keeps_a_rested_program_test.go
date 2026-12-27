package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// Verifies that an identical save keeps a rested Program unless the command
// needs checkers again. Replacing it copies the project indexes (#3547).
//
//  1. Check one module and rest the Program.
//  2. Save identical text, compare diagnostics and rest again.
//  3. Introduce a type error, rest and repeat the failing save.
//  4. Exercise global errors, statistics, emit and lost build information.
//
// @evidence contracts/testing.md#behavioral-verification Compile and Rest run on a private disk. Program identity distinguishes replacement during compilation from replacement during rest.
// @evidence contracts/testing.md#independent-expectations A string assigned to a number requires TS2322. Missing Array requires TS2318. Cached reports need no checkers. Global errors, type counts and the noEmitOnError check query them even with no file checks.
// @evidence contracts/testing.md#distinguishing-cases An edit changes the Program. Losing build information checks files on the same Program. Both need release. A cached error can block pending declarations.
// @evidence contracts/testing.md#execution-ownership This Go unit and its subtests use the in-memory command. No process or watcher starts.
func TestResidentCompilationKeepsARestedProgram(t *testing.T) {
  const plain = `"strict":true,"declaration":false`
  for _, options := range []string{plain, `"strict":true,"declaration":true`} {
    t.Run(options, func(t *testing.T) {
      p := newResidentProject(t, []string{"--noEmit"})
      p.configure(options)
      for _, variant := range []int{0, 2} {
        before := p.program()
        path := p.edit("src/other.ts", variant)
        change := ResidentChange{Complete: true, Paths: []string{path}}
        first := p.compile("changed", change)
        checked := p.program()
        if checked == before || first.Checked == 0 || strings.Contains(first.Output, "TS2322") != (variant == 2) {
          t.Fatalf("unexpected check: %+v", first)
        }
        p.host.Rest()
        held := p.program()
        if held == checked {
          t.Fatal("rest retained the checked Program")
        }
        p.edit("src/other.ts", variant)
        same := p.compile("identical save", change)
        if p.program() != held || same.Checked != 0 || same.Status != first.Status || same.Output != first.Output {
          t.Fatalf("identical save changed the Program or report: %+v", same)
        }
        p.host.Rest()
        if p.program() != held {
          t.Error("rest replaced a Program that only replayed cached diagnostics")
        }
      }
    })
  }

  for _, mode := range []string{"global", "--diagnostics", "--extendedDiagnostics", "--incremental", "--noEmitOnError"} {
    t.Run(mode, func(t *testing.T) {
      args := []string{"--noEmit"}
      if mode == "--noEmitOnError" {
        args = []string{mode}
      } else if mode != "global" {
        args = append(args, mode)
      }
      p := newResidentProject(t, args)
      p.configure(plain)
      if mode == "global" {
        p.disk.write("/project/src/library.d.ts", strings.Replace(residentLibrary, "interface Array", "interface MissingArray", 1))
      }
      p.edit("src/other.ts", 0)
      first := p.host.Compile(ResidentChange{})
      checked := p.program()
      p.host.Rest()
      held := p.program()
      if first.Declined || (first.Status != 0) != (mode == "global") || held == checked {
        t.Fatalf("unexpected initial check or rest: %+v", first)
      }
      if mode == "--incremental" {
        delete(p.disk.files, p.buildInformation())
      }
      same := p.host.Compile(ResidentChange{Complete: true, Paths: []string{p.edit("src/other.ts", 0)}})
      if same.Declined || same.Status != first.Status || p.program() != held || (same.Checked != 0) != (mode == "--incremental") {
        t.Fatalf("unexpected repeat: %+v", same)
      }
      switch mode {
      case "global":
        if same.Output != first.Output || !strings.Contains(same.Output, "TS2318") {
          t.Fatalf("missing global diagnostic: %q", same.Output)
        }
      case "--incremental":
        p.buildInformation()
      case "--diagnostics", "--extendedDiagnostics":
        if !strings.Contains(same.Output, "Types") {
          t.Fatalf("missing checker statistics: %q", same.Output)
        }
      }
      p.host.Rest()
      if p.program() == held {
        t.Error("rest retained the Program after checker work")
      }
    })
  }
}
