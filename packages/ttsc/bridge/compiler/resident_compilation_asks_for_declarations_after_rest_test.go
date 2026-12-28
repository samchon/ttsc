package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationAsksForDeclarationsAfterRest verifies a save without a
// change after the checkers were given up, where only the config holds outputs
// back.
//
// Another config can ask for those outputs later, so they stay due, and so does
// the question whether each declaration can be written.
//
//  1. Check a clean project and one whose declaration cannot be written.
//  2. Rest each, save it unchanged twice, and require the same report without a
//     file checked or parsed.
//  3. Repair the declaration, and require a clean report.
//
// @evidence contracts/testing.md#behavioral-verification The resident compile answers a rested project through upstream's declaration stage.
// @evidence contracts/testing.md#independent-expectations Every answer is compared with a new tsc over the same disk.
// @evidence contracts/testing.md#distinguishing-cases The same save follows a clean declaration stage and one with an error.
// @evidence contracts/testing.md#execution-ownership Go unit over the resident fixture's disk in memory; it starts no process.
func TestResidentCompilationAsksForDeclarationsAfterRest(t *testing.T) {
  for name, variant := range map[string]int{"clean": 0, "private field": 3} {
    p := openResidentProject(t, nil, `"strict":true,"noEmit":true`)
    other := ResidentChange{Complete: true, Paths: []string{p.edit("src/other.ts", variant)}}
    first := p.compile(name, ResidentChange{})
    if strings.Contains(first.Output, "TS4094") != (variant == 3) {
      t.Fatalf("%s: %q", name, first.Output)
    }
    for range 2 {
      p.host.Rest()
      if same := p.compile(name, other); same.Loaded || same.Parsed != 0 || same.Checked != 0 || same.Output != first.Output {
        t.Errorf("%s: an unchanged save after rest: %+v", name, same)
      }
    }
    p.edit("src/other.ts", 0)
    if repaired := p.compile(name, other); repaired.Status != 0 {
      t.Errorf("%s: %q", name, repaired.Output)
    }
  }
}
