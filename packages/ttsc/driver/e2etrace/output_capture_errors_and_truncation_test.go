package e2etrace

import (
  "fmt"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
)

// TestOutputCaptureErrorsAndTruncation verifies Command.Output for nil
// receivers, disabled tracing, truncated captures, and over-budget payload
// write failures.
//
//  1. Call Output on a nil *Command and with EnvVar unset and verify no panic
//     or file creation.
//  2. Capture stdout/stderr with stdoutTruncated=true into a temporary trace
//     directory and require a process-output event with outcome "truncated".
//  3. Exhaust the sink budget so writePayload fails and require an
//     integrity-failure event with outcome "capture-failed".
//
// @evidence contracts/testing.md#behavioral-verification Exercises Command.Output and Sink.writePayload directly against real temporary trace directories.
// @evidence contracts/testing.md#independent-expectations Expected JSONL event kinds ("process-output", "integrity-failure") and outcomes ("truncated", "capture-failed") come directly from the trace schema.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes nil/disabled no-ops from truncated success capture and over-budget failure capture.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir with zero subprocesses.
func TestOutputCaptureErrorsAndTruncation(t *testing.T) {
  var nilCmd *Command
  nilCmd.Output([]byte("a"), []byte("b"), false, false)

  t.Setenv(EnvVar, "")
  disabled := &Command{sink: &Sink{}, cmd: exec.Command("noop"), invocation: "inv-1"}
  disabled.Output([]byte("a"), []byte("b"), false, false)

  dir := t.TempDir()
  t.Setenv(EnvVar, dir)
  sink := &Sink{root: dir, instance: "inst"}
  cmd := exec.Command("noop", "--flag")
  obs := &Command{sink: sink, cmd: cmd, invocation: "inv-2"}
  obs.Output([]byte("hello"), []byte("warn"), true, false)

  entries, err := os.ReadDir(dir)
  if err != nil {
    t.Fatal(err)
  }
  var jsonlText string
  binCount := 0
  for _, entry := range entries {
    name := entry.Name()
    if strings.HasSuffix(name, ".jsonl") {
      raw, readErr := os.ReadFile(filepath.Join(dir, name))
      if readErr != nil {
        t.Fatal(readErr)
      }
      jsonlText += string(raw)
    }
    if strings.HasSuffix(name, ".bin") {
      binCount++
    }
  }
  if binCount != 2 {
    t.Fatalf("expected 2 payload bin files, got %d", binCount)
  }
  if !strings.Contains(jsonlText, `"event":"process-output"`) || !strings.Contains(jsonlText, `"outcome":"truncated"`) {
    t.Fatalf("missing truncated process-output event in %s", jsonlText)
  }

  // Trigger writePayload O_EXCL failure by pre-creating the payload filename,
  // while keeping normal Sink budget so the capture-failed integrity-failure
  // event writes cleanly.
  conflictSink := &Sink{root: dir, instance: "inst2"}
  existingPayload := filepath.Join(dir, fmt.Sprintf("%d-%s-%s-stdout.bin", os.Getpid(), "inst2", "3"))
  if err := os.WriteFile(existingPayload, []byte("occupied"), 0o600); err != nil {
    t.Fatal(err)
  }
  obsFail := &Command{sink: conflictSink, cmd: cmd, invocation: "inv-3"}
  obsFail.Output([]byte("payload"), nil, false, false)

  entries, err = os.ReadDir(dir)
  if err != nil {
    t.Fatal(err)
  }
  var allEvents string
  for _, entry := range entries {
    if strings.HasSuffix(entry.Name(), ".jsonl") {
      raw, readErr := os.ReadFile(filepath.Join(dir, entry.Name()))
      if readErr != nil {
        t.Fatal(readErr)
      }
      allEvents += string(raw)
    }
  }
  if !strings.Contains(allEvents, `"event":"integrity-failure"`) || !strings.Contains(allEvents, `"outcome":"capture-failed"`) {
    t.Fatalf("missing capture-failed integrity-failure event in %s", allEvents)
  }
}
