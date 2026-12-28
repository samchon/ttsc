package command

import (
  "io"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/execute/tsc"
  "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestProcessAnswersWithoutATerminal verifies what the resident compile tells
// upstream's reporters about the process they think they run in.
//
// The report is collected, not printed. A width or a second stream would format
// it for a terminal that is not there, and a started process would outlive it.
//
//  1. Write to both streams, and read one report in the order of the writes.
//  2. Ask for the terminal, a known, an unknown and an unavailable variable.
//  3. Ask for a process, and require a refusal.
//
// @evidence contracts/testing.md#behavioral-verification Calls the system that upstream's emit receives, through its own interface.
// @evidence contracts/testing.md#independent-expectations The text, the width and each variable are written in the case.
// @evidence contracts/testing.md#distinguishing-cases A process with an environment and one without separate a missing variable from a missing reader.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over memory; the only process it asks for is refused.
func TestProcessAnswersWithoutATerminal(t *testing.T) {
  started := Start(&compiler.ResidentCompilationOptions{
    CurrentDirectory: "/project",
    LibraryDirectory: "/compiler",
    Environment:      func(name string) (string, bool) { return name + " is set", name == "KNOWN" },
  }, nil).(*process)
  var system tsc.System = started
  for _, step := range []struct {
    writer io.Writer
    text   string
  }{{system.Writer(), "report "}, {system.ErrorWriter(), "error "}, {system.Writer(), "summary"}} {
    if _, err := io.WriteString(step.writer, step.text); err != nil {
      t.Fatal(err)
    }
  }
  if got := started.output.String(); got != "report error summary" {
    t.Errorf("the report is %q", got)
  }
  if system.WriteOutputIsTTY() || system.GetWidthOfTerminal() != 0 {
    t.Errorf("the report is written for a terminal of width %d", system.GetWidthOfTerminal())
  }
  if value, set := system.GetEnvironmentVariable("KNOWN"); value != "KNOWN is set" || !set {
    t.Errorf("KNOWN is %q (set=%v)", value, set)
  }
  if _, set := system.GetEnvironmentVariable("OTHER"); set {
    t.Error("OTHER is set")
  }
  bare := Start(&compiler.ResidentCompilationOptions{CurrentDirectory: "/project", LibraryDirectory: "/compiler"}, nil).(*process)
  if value, set := bare.GetEnvironmentVariable("KNOWN"); value != "" || set {
    t.Errorf("without a reader KNOWN is %q (set=%v)", value, set)
  }
  if child, err := started.Spawn([]string{"mapper"}, "/project", io.Discard); child != nil || err == nil {
    t.Errorf("a process was started: %v (%v)", child, err)
  }
}
