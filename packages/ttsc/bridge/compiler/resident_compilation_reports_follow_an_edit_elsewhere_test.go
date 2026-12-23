package compiler_test

import (
  "slices"
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationReportsFollowAnEditElsewhere verifies a file that
// nobody edited loses its kept report when an edit elsewhere outdates it, and
// keeps it when none does.
//
// A kept report is dropped by comparing declarations. Each edit here moves a
// report although the declaration compared stays the same text, or raises one
// outside the check.
//
//  1. Move a parameter that a caller's report points at, and delete the target of a
//     barrel: the reports follow, as in a build that finds no build information.
//  2. Change an internal member while another file is broken: its user is checked
//     after the repair.
//  3. Edit a file that reports a missing global type: the emit records that report,
//     and nothing is written again, also after a rest.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation answers after each edit; its reports, status and writes are observed.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine without build information is the oracle, and the authored sources state which file must fail.
// @evidence contracts/testing.md#distinguishing-cases A moved place, a lost export, a stripped member and a global report each pass a comparison of declarations alone.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationReportsFollowAnEditElsewhere(t *testing.T) {
  t.Run("related location", func(t *testing.T) {
    project := openResidentProject(t, []string{"--pretty"}, `"strict":true,"incremental":true`)
    callee, text := "/project/src/callee.ts", "export function callee(size: number): void {}\n"
    project.disk.write(callee, text)
    project.disk.write("/project/src/call.ts", "import { callee } from \"./callee\";\ncallee();\n")
    project.compile("first", ResidentChange{})
    // The declaration stays as it was, so tsc repeats the caller's report from
    // its build information, with the parameter's former place.
    project.forgets = true
    project.disk.write(callee, "// Moved.\n\n"+text)
    project.compile("moved", ResidentChange{Complete: true, Paths: []string{callee}})
  })
  t.Run("lost export", func(t *testing.T) {
    for _, option := range []string{"incremental", "composite"} {
      project := openResidentProject(t, nil, `"strict":true,"`+option+`":true`)
      project.edit("src/barrel.ts", 0)
      project.edit("src/added.ts", 1)
      project.compile("first", ResidentChange{})
      // A composite project records this declaration as the last that changed.
      project.compile("signature", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 2)}})
      // The barrel's declaration is the same text without its target.
      deleted := project.compile("deleted", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", -1)}})
      if !strings.Contains(deleted.Output, "has no exported member 'value'") {
        t.Errorf("%s: the importer of the barrel kept its result: %q", option, deleted.Output)
      }
    }
  })
  t.Run("internal member", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true,"stripInternal":true`)
    shape := "/project/src/shape.ts"
    write := func(size string) string {
      project.disk.write(shape, "export interface Shape {\n  /** @internal */\n  size: "+size+";\n}\n")
      return shape
    }
    write("number")
    project.disk.write("/project/src/user.ts", "import { Shape } from \"./shape\";\nexport const use = (shape: Shape): number => shape.size;\n")
    project.compile("first", ResidentChange{})
    // The emit of the broken cycle compares the shape, and no check does.
    project.compile("broken elsewhere", ResidentChange{Complete: true, Paths: []string{write("string"), project.edit("src/value.ts", 3)}})
    if repaired := project.compile("repaired", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", 0)}}); repaired.Status == 0 {
      t.Error("the user of the internal member kept its result")
    }
  })
  t.Run("global report", func(t *testing.T) {
    project := openResidentProject(t, nil, `"strict":true,"incremental":true`)
    walk, text := "/project/src/walk.ts", "export function* walk() {\n  yield 1;\n}\n"
    project.disk.write(walk, text)
    project.compile("first", ResidentChange{})
    // Comparing the declaration raises the report before the check does, so
    // checkers of their own check the file, and the emit has to know its result.
    project.disk.write(walk, "// Moved.\n"+text)
    moved := project.compile("moved", ResidentChange{Complete: true, Paths: []string{walk}})
    if !strings.Contains(moved.Output, "TS2318") {
      t.Fatalf("the library must lack a global type: %q", moved.Output)
    }
    // A new tsc process checks no file here, so it meets no such report and
    // takes the word that there are errors out of the build information, which
    // holds the report itself. A watch leaves the file alone.
    // The checkers that raised the report are gone after a rest.
    for _, rest := range []func(){func() {}, project.host.Rest} {
      rest()
      project.disk.asked = nil
      if settled := project.host.Compile(ResidentChange{Complete: true}); settled.Output != moved.Output || settled.Status != moved.Status {
        t.Errorf("nothing changed, but the answer: %d %q", settled.Status, settled.Output)
      }
      if index := slices.IndexFunc(project.disk.asked, func(act string) bool { return strings.HasPrefix(act, "write ") }); index >= 0 {
        t.Errorf("nothing changed, but %s", project.disk.asked[index])
      }
    }
  })
}
