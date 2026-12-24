package compiler_test

import (
  "runtime"
  "testing"
  "weak"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationReleasesTheProgramItNoLongerNeeds verifies the former
// Program is garbage after the next compile, and the checked one after a rest.
//
// A resident host lives as long as its watch. Whatever still refers to a former
// Program holds all of its files and checkers for that time.
//
//  1. Edit in place and load again: the previous Program is garbage afterwards.
//  2. Rest the host after a load, after an edit whose reports stay stored, and
//     after its repair: the Program that was checked is garbage too, nothing is
//     asked of the disk, and its changes stay compared.
//  3. Rest a second time: nothing is replaced again. The next compile answers as
//     before.
//
// @evidence contracts/testing.md#behavioral-verification The garbage collector decides whether the actual host still holds a Program; the disk records what a rest asks.
// @evidence contracts/testing.md#independent-expectations A Program nobody needs must be collectable. The answers after each rest are compared with upstream's execute.CommandLine.
// @evidence contracts/testing.md#distinguishing-cases An update and a load, and rests with and without stored reports, once and twice.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationReleasesTheProgramItNoLongerNeeds(t *testing.T) {
  project := openResidentProject(t, nil, `"strict":true`)
  project.compile("first", ResidentChange{})
  for _, c := range []struct {
    name    string
    file    string
    variant int
  }{{"in place", "src/value.ts", 1}, {"loaded", "src/reader.ts", 1}} {
    previous := weak.Make(project.program())
    project.compile(c.name, ResidentChange{Complete: true, Paths: []string{project.edit(c.file, c.variant)}})
    runtime.GC()
    if previous.Value() != nil {
      t.Errorf("%s: the previous Program is still held", c.name)
    }
  }
  // The first rest follows the load, without another edit.
  for _, variant := range []int{-1, 2, 0} {
    if variant >= 0 {
      edited := project.compile("before the rest", ResidentChange{Complete: true, Paths: []string{project.edit("src/value.ts", variant)}})
      if (edited.Status != 0) != (variant == 2) {
        t.Fatalf("variant %d: status %d", variant, edited.Status)
      }
    }
    previous := weak.Make(project.program())
    project.disk.asked = nil
    project.host.Rest()
    runtime.GC()
    if previous.Value() != nil {
      t.Error("the rested host still holds the Program that was checked")
    }
    if len(project.disk.asked) != 0 {
      t.Errorf("the rest did %q", project.disk.asked)
    }
    rested, settled, replacements := HeldProgram(project.host)
    // The next compile would compare the same generation again.
    if !settled {
      t.Error("the rest forgot that the changes were compared")
    }
    if project.host.Rest(); project.program() != rested {
      t.Error("a second rest replaced a Program without checkers")
    }
    // A watch may rest any number of times between two edits.
    if replacements != 1 {
      t.Errorf("%d hosts of rests pile up", replacements)
    }
    project.compile("after the rest", ResidentChange{Complete: true})
  }
}
