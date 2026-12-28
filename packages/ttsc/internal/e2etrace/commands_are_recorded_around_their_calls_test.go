package e2etrace

import (
  "encoding/json"
  "errors"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
)

// tracedEvent is one line of a trace file.
type tracedEvent struct {
  Event      string         `json:"event"`
  Sequence   int            `json:"sequence"`
  Invocation string         `json:"invocation"`
  Pid        int            `json:"pid"`
  Argv       []string       `json:"argv"`
  Cwd        string         `json:"cwd"`
  Data       map[string]any `json:"data"`
}

// readTrace returns the events of the only trace file below root and the names
// of the other files.
func readTrace(t *testing.T, root string) (events []tracedEvent, payloads []string) {
  t.Helper()
  entries, err := os.ReadDir(root)
  if err != nil {
    t.Fatal(err)
  }
  for _, entry := range entries {
    if filepath.Ext(entry.Name()) != ".jsonl" {
      payloads = append(payloads, entry.Name())
      continue
    }
    if events != nil {
      t.Fatalf("a second trace file: %s", entry.Name())
    }
    text, err := os.ReadFile(filepath.Join(root, entry.Name()))
    if err != nil {
      t.Fatal(err)
    }
    for _, line := range strings.Split(strings.TrimSpace(string(text)), "\n") {
      var event tracedEvent
      if err := json.Unmarshal([]byte(line), &event); err != nil {
        t.Fatalf("%q: %v", line, err)
      }
      events = append(events, event)
    }
  }
  return events, payloads
}

// TestCommandsAreRecordedAroundTheirCalls verifies the events of one command:
// its attempts, its start, its end and its captured output.
//
// CI counts processes from these events, and a trace that claims a start or an
// exit nobody observed counts wrong ones. The trace must never change the
// command, so every failure of it stays inside.
//
//  1. Record a command that starts, is waited for and ends, with its output.
//  2. Record one that never starts, and one whose output was cut.
//  3. Record the same output twice: the second is a failure event.
//  4. Observe without a trace, and through a writer of another root.
//
// @evidence contracts/testing.md#behavioral-verification The production observer writes real files, which are read back.
// @evidence contracts/testing.md#independent-expectations Event names, counts and payload names are written out from the reader's contract in workspace-cost.cjs and verify-test-transfers.mjs; the digest is that of the authored text.
// @evidence contracts/testing.md#distinguishing-cases A started command beside one that failed to start, a whole output beside a cut one, a first capture beside a repeated one, a named root beside none and another.
// @evidence contracts/testing.md#execution-ownership One in-process unit over a test-owned directory and a writer of its own. The commands are values that never run.
func TestCommandsAreRecordedAroundTheirCalls(t *testing.T) {
  root := t.TempDir()
  t.Setenv("TTSC_E2E_TRACE", root)
  sink := &traceWriter{}
  command := &exec.Cmd{Path: "/bin/tool", Args: []string{"tool", "run"}, Dir: "/work"}

  started := sink.beginCommand(command, "Start", "callsite")
  command.Process = &os.Process{Pid: 7}
  started.Result(nil)
  started.BeginWait()
  command.ProcessState = &os.ProcessState{}
  started.Result(nil)
  started.Output([]byte("out"), nil, false, false)
  started.Output([]byte("again"), nil, false, false)

  missing := &exec.Cmd{Path: "/bin/none", Args: []string{"none"}}
  failed := sink.beginCommand(missing, "Start")
  failed.Result(errors.New("not found"))
  failed.Output(nil, []byte("cut"), false, true)

  events, payloads := readTrace(t, root)
  first := []string{"process-attempt", "process-start", "process-attempt", "process-result", "process-output", "integrity-failure"}
  names := append(first, "process-attempt", "process-result", "process-output")
  if len(events) != len(names) || len(payloads) != 4 {
    t.Fatalf("%d events and the payloads %q: %+v", len(events), payloads, events)
  }
  for index, event := range events {
    ordinal, argv, pid := "1", "tool run", 7
    if index >= len(first) {
      ordinal, argv, pid = "2", "none", 0
    } else if index == 0 {
      pid = 0
    }
    if event.Event != names[index] || event.Sequence != index+1 || event.Pid != pid ||
      event.Invocation != sink.instance+":"+ordinal || strings.Join(event.Argv, " ") != argv {
      t.Errorf("event %d: %+v, want %s", index, event, names[index])
    }
  }
  for index, want := range []map[string]any{
    {"method": "Start", "owner": "callsite", "started": false, "exitObserved": false, "cwdInherited": false, "error": nil, "startUpperBound": nil},
    {"method": "Start", "started": true, "exitObserved": false},
    {"method": "Wait", "started": true, "exitObserved": false},
    {"method": "Wait", "exitObserved": true, "exitCode": float64(0), "success": true, "error": nil},
    {"outcome": "complete", "stdoutTruncated": false},
    {"outcome": "capture-failed"},
    {"method": "Start", "owner": nil, "started": false, "cwdInherited": true},
    {"method": "Start", "started": false, "error": "not found"},
    {"outcome": "truncated", "stderrTruncated": true},
  } {
    for name, value := range want {
      if got := events[index].Data[name]; got != value {
        t.Errorf("event %d: %s is %v, want %v", index, name, got, value)
      }
    }
  }
  stdout, _ := events[4].Data["stdout"].(map[string]any)
  raw, _ := stdout["raw"].(map[string]any)
  name, _ := raw["path"].(string)
  text, err := os.ReadFile(filepath.Join(root, name))
  // printf out | sha256sum
  const digest = "762069bc07a6e1b5df123a5ae7bd91c10daa04694fbaa17fba0cd6a8dcce8f22"
  if err != nil || string(text) != "out" || !strings.HasSuffix(name, "-1-stdout.bin") || raw["bytes"] != float64(3) || stdout["sha256"] != digest {
    t.Errorf("the captured output is %q in %q: %v, %v", text, name, stdout, err)
  }

  // Another root, or none, records nothing for the same writer.
  other := t.TempDir()
  for _, selected := range []string{other, ""} {
    t.Setenv("TTSC_E2E_TRACE", selected)
    late := sink.beginCommand(command, "Run")
    if late != nil {
      t.Errorf("a writer of %s observes for %q", root, selected)
    }
    late.BeginWait()
    late.Result(nil)
    late.Output(nil, nil, false, false)
    started.Result(nil)
    started.Output(nil, nil, false, false)
  }
  if entries, err := os.ReadDir(other); err != nil || len(entries) != 0 {
    t.Errorf("another root received %v, %v", entries, err)
  }
  if again, _ := readTrace(t, root); len(again) != len(events) {
    t.Errorf("%d events were added without their root", len(again)-len(events))
  }
}
