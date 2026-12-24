package compiler_test

import (
  "maps"
  "slices"
  "strings"
  "sync/atomic"
  "testing"
  "time"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationPrintsTheStatisticsOfTsc verifies `--diagnostics`
// prints the lines tsc prints, but for a phase the resident compile did not
// have.
//
// The lines come from times the resident compile takes itself, so a phase it
// forgot to measure would be missing without an error.
//
//  1. Compile with statistics for the first time: the lines are those of tsc.
//  2. Compile an edit: they are those of tsc without the config's, which an update
//     does not read.
//
// @evidence contracts/testing.md#behavioral-verification The actual ResidentCompilation prints with a clock of the test's own.
// @evidence contracts/testing.md#independent-expectations Upstream's execute.CommandLine on a copy of the disk names the lines. Their values are times and are not compared.
// @evidence contracts/testing.md#distinguishing-cases A load and an update, with and without build information.
// @evidence contracts/testing.md#execution-ownership Go unit over an in-memory disk; no process starts.
func TestResidentCompilationPrintsTheStatisticsOfTsc(t *testing.T) {
  lines := func(output string) (names []string) {
    for line := range strings.Lines(output) {
      name, _, _ := strings.Cut(line, ":")
      names = append(names, name)
    }
    return names
  }
  for _, options := range []string{`"strict":true`, `"strict":true,"incremental":true`} {
    project := openResidentProject(t, []string{"--diagnostics"}, options)
    var ticks atomic.Int64
    project.options.Now = func() time.Time { return time.UnixMilli(ticks.Add(1)) }
    project.host = NewResidentCompilation(project.options)
    for index, change := range []ResidentChange{{}, {Complete: true, Paths: []string{"/project/src/value.ts"}}} {
      if index == 1 {
        project.edit("src/value.ts", 1)
      }
      _, output := project.tsc(&residentDisk{files: maps.Clone(project.disk.files), clock: project.disk.clock}, project.options.Args)
      want := lines(output)
      if !slices.Contains(want, "Config time") {
        t.Fatalf("tsc prints no statistics: %q", output)
      }
      if index == 1 {
        want = slices.DeleteFunc(want, func(name string) bool { return name == "Config time" })
      }
      if got := lines(project.host.Compile(change).Output); !slices.Equal(got, want) {
        t.Errorf("%s, compile %d: %q, want %q", options, index, got, want)
      }
    }
  }
}
