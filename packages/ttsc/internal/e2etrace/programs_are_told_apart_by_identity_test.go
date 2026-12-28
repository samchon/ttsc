package e2etrace

import (
  "os"
  "strings"
  "testing"
)

// TestProgramsAreToldApartByIdentity verifies the events of driver Programs.
//
// CI counts how many Programs a command built. Two events of one Program must
// carry one identity, or a reuse would count as a second build.
//
//  1. Record the construction and the outcome of one Program, then the
//     construction of another one.
//  2. Require the identity of the first in its two events only.
//  3. Record without a trace, and require nothing.
//
// @evidence contracts/testing.md#behavioral-verification The events of a real trace file carry the given origin, outcome and reuse, and one generation per value.
// @evidence contracts/testing.md#independent-expectations The members are the authored arguments. Only equality of the generations is compared, since an address is no literal.
// @evidence contracts/testing.md#distinguishing-cases The first two events share a value and differ in all else. The third shares all else with the first and has another value.
// @evidence contracts/testing.md#execution-ownership The unit writes through a writer of its own to a temporary folder. The wrapper Program passes the same arguments to the writer of the process.
func TestProgramsAreToldApartByIdentity(t *testing.T) {
  root := t.TempDir()
  t.Setenv("TTSC_E2E_TRACE", root)
  sink := &traceWriter{}
  first, second := new(int), new(int)
  sink.program("program-construction", "driver-create", "constructor-returned", false, first)
  sink.program("program-load-outcome", "driver-update", "facade-installed", true, first)
  sink.program("program-construction", "driver-create", "constructor-returned", false, second)
  events, _ := readTrace(t, root)
  if len(events) != 3 {
    t.Fatalf("three calls gave %+v", events)
  }
  working, err := os.Getwd()
  if err != nil {
    t.Fatal(err)
  }
  for index, want := range []struct {
    event, origin, outcome string
    reused                 bool
  }{
    {"program-construction", "driver-create", "constructor-returned", false},
    {"program-load-outcome", "driver-update", "facade-installed", true},
    {"program-construction", "driver-create", "constructor-returned", false},
  } {
    got := events[index]
    if got.Event != want.event || got.Data["origin"] != want.origin || got.Data["outcome"] != want.outcome || got.Data["reusedData"] != want.reused ||
      got.Pid != os.Getpid() || got.Cwd != working || strings.Join(got.Argv, "\n") != strings.Join(os.Args, "\n") {
      t.Errorf("event %d is %+v", index, got)
    }
  }
  identity := func(index int) any { return events[index].Data["generation"] }
  if identity(0) == nil || identity(0) != identity(1) || identity(0) == identity(2) {
    t.Errorf("the generations are %v, %v and %v", identity(0), identity(1), identity(2))
  }

  t.Setenv("TTSC_E2E_TRACE", "")
  sink.program("program-construction", "driver-create", "constructor-returned", false, first)
  if later, _ := readTrace(t, root); len(later) != 3 {
    t.Errorf("a Program was recorded without a trace: %+v", later[3:])
  }
}
