package e2etrace

import (
  "os"
  "os/exec"
  "path/filepath"
  "testing"
)

// TestAFailedWriterEndsItsTrace verifies a trace that cannot be completed says
// so once and then stays silent.
//
// CI counts the events of a finished trace. A later event behind a lost one
// would make the shortened count look whole.
//
//  1. Fill the budget, then record a command with output.
//  2. Take the directory away, then bring it back.
//  3. Give an event a value that JSON cannot hold.
//  4. Require no event after the failure in each case.
//
// @evidence contracts/testing.md#behavioral-verification The production writer meets a spent budget, a missing directory and an unencodable value on real files.
// @evidence contracts/testing.md#independent-expectations The failure event and its reasons are the literals verify-test-transfers.mjs and a reader of a failed run look for.
// @evidence contracts/testing.md#distinguishing-cases A budget that still holds the event beside one that is a byte short, and a lost event beside a payload refused alone.
// @evidence contracts/testing.md#execution-ownership One in-process unit whose writers are its own values over test-owned directories. No large file is written: the count of written bytes is set.
func TestAFailedWriterEndsItsTrace(t *testing.T) {
  command := &exec.Cmd{Path: "/bin/tool", Args: []string{"tool"}}
  record := func(sink *traceWriter) *Command {
    observation := sink.beginCommand(command, "Run")
    observation.Result(nil)
    return observation
  }

  t.Run("budget", func(t *testing.T) {
    root := t.TempDir()
    t.Setenv("TTSC_E2E_TRACE", root)
    sink := &traceWriter{}
    observation := record(sink)
    // The next event still fits, and its payload does not.
    sink.bytes = writerBudget - failureReserve - 4096
    observation.Output(make([]byte, 4097), nil, false, false)
    sink.bytes = writerBudget - failureReserve
    observation.Result(nil)
    observation.Result(nil)
    if sink.beginCommand(command, "Run") != nil {
      t.Error("a failed writer still observes")
    }
    events, payloads := readTrace(t, root)
    if len(events) != 4 || len(payloads) != 0 || events[2].Data["outcome"] != "capture-failed" {
      t.Fatalf("the events are %+v beside %q", events, payloads)
    }
    if last := events[3]; last.Event != "integrity-failure" || last.Sequence != 4 ||
      last.Data["outcome"] != "writer-budget-exceeded" || last.Argv != nil || last.Cwd != "" {
      t.Errorf("the spent budget is recorded as %+v", last)
    }
  })

  t.Run("directory", func(t *testing.T) {
    root := filepath.Join(t.TempDir(), "trace")
    t.Setenv("TTSC_E2E_TRACE", root)
    sink := &traceWriter{}
    observation := sink.beginCommand(command, "Run")
    if observation == nil {
      t.Fatal("the invocation needs no directory")
    }
    if err := os.Mkdir(root, 0o755); err != nil {
      t.Fatal(err)
    }
    observation.Result(nil)
    if entries, err := os.ReadDir(root); err != nil || len(entries) != 0 {
      t.Errorf("a lost event was followed by %v, %v", entries, err)
    }
  })

  t.Run("value", func(t *testing.T) {
    root := t.TempDir()
    t.Setenv("TTSC_E2E_TRACE", root)
    sink := &traceWriter{}
    observation := record(sink)
    sink.writeEvent("event", observation.invocation, 0, nil, "", map[string]any{"value": func() {}})
    observation.Result(nil)
    if events, _ := readTrace(t, root); len(events) != 2 {
      t.Errorf("an event that cannot be encoded was followed by %+v", events[2:])
    }
  })
}
