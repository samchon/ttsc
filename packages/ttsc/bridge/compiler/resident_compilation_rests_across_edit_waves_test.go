package compiler_test

import (
  "fmt"
  "runtime"
  "strings"
  "testing"
  "weak"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationRestsAcrossEditWaves verifies that rest releases each
// checked Program across partial and full replacements while an equal save keeps
// the correct report (#3063).
//
//  1. Load 34 modules so changing all but one still exceeds the update limit.
//  2. Introduce and repair one type error per edited module in each wave.
//  3. Rest, collect and require the checked Program to be gone.
//  4. Repeat the saved report without another parse or check.
//
// @evidence contracts/testing.md#behavioral-verification The resident command checks real modules on an in-memory disk. Weak references track the checked Program across rest.
// @evidence contracts/testing.md#independent-expectations Each boolean assigned to a number requires TS2322. Unchanged inputs require no further checking.
// @evidence contracts/testing.md#distinguishing-cases A surviving checked source requires comparison. Replacing every module permits a fresh snapshot. Both cases cover failed checks and recovery.
// @evidence contracts/testing.md#execution-ownership This Go unit owns one disk and one resident compiler. Only the test collects between commands. No watcher or subprocess runs.
func TestResidentCompilationRestsAcrossEditWaves(t *testing.T) {
  project := newResidentProject(t, []string{"--noEmit"})
  project.configure(`"strict":true,"skipLibCheck":true,"declaration":false`)
  paths := make([]string, 34)
  for i := range paths {
    paths[i] = fmt.Sprintf("/project/src/m%d.ts", i)
  }
  for _, wave := range []struct {
    name, value    string
    edited, errors int
  }{
    {"initial", "0", 34, 0},
    {"partial-errors", "false", 33, 33},
    {"partial-repair", "1", 33, 0},
    {"full-errors", "false", 34, 34},
    {"full-repair", "2", 34, 0},
  } {
    for _, file := range paths[:wave.edited] {
      project.disk.write(file, "export const x: number = "+wave.value+";\n")
    }
    result := project.host.Compile(ResidentChange{Complete: true, Paths: paths[:wave.edited]})
    if result.Declined || !result.Loaded || (result.Status != 0) != (wave.errors != 0) ||
      strings.Count(result.Output, "TS2322") != wave.errors {
      t.Fatalf("%s: unexpected response: %+v", wave.name, result)
    }
    checked := weak.Make(project.program())
    project.disk.asked = nil
    project.host.Rest()
    runtime.GC()
    if checked.Value() != nil {
      t.Errorf("%s: the checked Program survived rest", wave.name)
    }
    repeat := project.host.Compile(ResidentChange{Complete: true})
    if repeat.Declined || repeat.Loaded || repeat.Parsed != 0 || repeat.Checked != 0 ||
      repeat.Status != result.Status || repeat.Output != result.Output {
      t.Fatalf("%s: lost the saved result: %+v", wave.name, repeat)
    }
  }
}
