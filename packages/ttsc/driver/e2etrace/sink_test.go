package e2etrace

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestSinkAndInvocationRecordAndCaptureWithinBudget verifies the shared Sink
// and Invocation surface used by sibling native plugin hosts (lint, evidence).
//
//  1. Require nil-safety for nil Sink, nil Invocation, relative roots and
//     non-existent directories when RequireExistingDir is set.
//  2. Open two invocations on one Sink, record events without mutating caller
//     maps, and capture non-empty, empty, nil, over-limit and duplicate labels.
//  3. Exhaust the regular budget on a small-budget Sink and require regular
//     events/captures to emit trace-integrity-failure inside FailureReserve
//     without exceeding Budget.
//
// @evidence contracts/testing.md#behavioral-verification Exercises Sink.Open, OpenFrom, BytesWritten and Invocation.ID, Ordinal, Record, RecordIntegrityFailure and Capture against real temporary files.
// @evidence contracts/testing.md#independent-expectations Verifies exact schema-v1 fields, non-mutation of input maps, exclusive capture outcomes and strict Budget ceilings from the trace contract.
// @evidence contracts/testing.md#distinguishing-cases Covers nil receivers, relative and missing dirs, non-empty vs empty vs nil vs over-limit vs duplicate captures, unencodable values and regular-vs-reserve budget boundaries.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test over t.TempDir and t.Setenv with no child processes or network calls.
func TestSinkAndInvocationRecordAndCaptureWithinBudget(t *testing.T) {
  var nilSink *Sink
  if nilSink.OpenFrom(t.TempDir()) != nil || nilSink.BytesWritten() != 0 {
    t.Fatal("nil Sink must be disabled")
  }
  var nilInv *Invocation
  if nilInv.ID() != "" || nilInv.Ordinal() != 0 {
    t.Fatal("nil Invocation must return zero identifiers")
  }
  nilInv.Record("ignored", 0, map[string]any{"k": "v"})
  nilInv.RecordIntegrityFailure(map[string]any{"k": "v"})
  if got := nilInv.Capture("stdout", []byte("x"), 10); got.Outcome != CaptureAbsent {
    t.Fatalf("nil Invocation Capture = %+v, want CaptureAbsent", got)
  }

  root := t.TempDir()
  missingDir := filepath.Join(root, "missing")
  strict := &Sink{RequireExistingDir: true}
  if strict.OpenFrom("") != nil || strict.OpenFrom("relative/path") != nil || strict.OpenFrom(missingDir) != nil {
    t.Fatal("RequireExistingDir sink must reject empty, relative and missing directories")
  }

  t.Setenv(EnvVar, root)
  first := strict.Open()
  if first == nil || first.Ordinal() != 1 || !strings.HasSuffix(first.ID(), ":1") {
    t.Fatalf("unexpected first invocation: %+v", first)
  }
  if strict.OpenFrom(t.TempDir()) != nil {
    t.Fatal("Sink must reject a second distinct root")
  }
  second := strict.OpenFrom(root)
  if second == nil || second.Ordinal() != 2 || !strings.HasSuffix(second.ID(), ":2") {
    t.Fatalf("unexpected second invocation: %+v", second)
  }

  input := map[string]any{"bridge": "demo"}
  first.Record("bridge-result", 42, input)
  if _, mutated := input["writerRuntime"]; mutated {
    t.Fatal("Record must not mutate caller data map")
  }

  if got := first.Capture("nil", nil, 0); got.Outcome != CaptureAbsent {
    t.Fatalf("nil body = %+v, want CaptureAbsent", got)
  }
  saved := first.Capture("stdout", []byte("hello"), 1024)
  if saved.Outcome != CaptureComplete || saved.Length != 5 || saved.Written != 5 || !strings.HasSuffix(saved.Path, "-1-stdout.bin") {
    t.Fatalf("complete capture = %+v", saved)
  }
  raw, err := os.ReadFile(filepath.Join(root, saved.Path))
  if err != nil || string(raw) != "hello" {
    t.Fatalf("read captured payload: %q, %v", raw, err)
  }

  // Duplicate label on same invocation hits O_EXCL -> CaptureIOFailed.
  dup := first.Capture("stdout", []byte("again"), 1024)
  if dup.Outcome != CaptureIOFailed || dup.Err == nil {
    t.Fatalf("duplicate capture = %+v, want CaptureIOFailed", dup)
  }

  // Empty non-nil payload succeeds and charges 1 byte against the sink budget.
  beforeEmpty := strict.BytesWritten()
  empty := second.Capture("empty", []byte{}, 1024)
  if empty.Outcome != CaptureComplete || empty.Length != 0 || empty.Written != 0 || strict.BytesWritten() != beforeEmpty+1 {
    t.Fatalf("empty capture = %+v, bytes %d -> %d", empty, beforeEmpty, strict.BytesWritten())
  }

  // Exceeding per-payload limit returns CaptureTooLarge without writing.
  tooBig := second.Capture("big", []byte("123456"), 5)
  if tooBig.Outcome != CaptureTooLarge || tooBig.Path != "" {
    t.Fatalf("over-limit capture = %+v, want CaptureTooLarge", tooBig)
  }

  // Unencodable event triggers a single trace-integrity-failure record.
  second.Record("bad-event", 0, map[string]any{"fn": func() {}})
  second.RecordIntegrityFailure(map[string]any{"operation": "explicit-check"})

  events, payloads := readTrace(t, root)
  if len(payloads) != 2 {
    t.Fatalf("expected 2 payload files (stdout + empty), got %q", payloads)
  }
  if len(events) != 3 {
    t.Fatalf("expected 3 events (bridge-result + unencodable failure + explicit failure), got %+v", events)
  }
  if events[0].Event != "bridge-result" || events[0].Pid != 42 || events[0].Invocation != first.ID() {
    t.Fatalf("unexpected first event: %+v", events[0])
  }
  if events[1].Event != "trace-integrity-failure" || events[1].Data["failedEvent"] != "bad-event" {
    t.Fatalf("unexpected second event: %+v", events[1])
  }
  if events[2].Event != "trace-integrity-failure" || events[2].Data["operation"] != "explicit-check" {
    t.Fatalf("unexpected third event: %+v", events[2])
  }

  // Small budget sink: regular event exceeds regular limit -> failure reserve records integrity failure, total <= Budget.
  smallRoot := t.TempDir()
  small := &Sink{Budget: 600, FailureReserve: 550, RequireExistingDir: true}
  inv := small.OpenFrom(smallRoot)
  if inv == nil {
    t.Fatal("small sink failed to open")
  }
  inv.Record("oversized", 1, map[string]any{"note": strings.Repeat("x", 100)})
  if capOver := inv.Capture("small", []byte{}, 10); capOver.Outcome != CaptureTooLarge {
    t.Fatalf("empty capture after budget spent = %+v, want CaptureTooLarge", capOver)
  }
  if small.BytesWritten() > small.Budget {
    t.Fatalf("BytesWritten %d exceeded Budget %d", small.BytesWritten(), small.Budget)
  }
  smallEvents, _ := readTrace(t, smallRoot)
  if len(smallEvents) != 1 || smallEvents[0].Event != "trace-integrity-failure" {
    t.Fatalf("expected 1 reserve integrity-failure event, got %+v", smallEvents)
  }

  // FailureReserve larger than Budget clamps reserve to Budget.
  clampedRoot := t.TempDir()
  clamped := &Sink{Budget: 500, FailureReserve: 900, RequireExistingDir: true}
  clampedInv := clamped.OpenFrom(clampedRoot)
  if clampedInv == nil {
    t.Fatal("clamped sink failed to open")
  }
  clampedInv.Record("exceeds-zero-regular-budget", 1, map[string]any{"k": "v"})
  clampedEvents, _ := readTrace(t, clampedRoot)
  if len(clampedEvents) != 1 || clampedEvents[0].Event != "trace-integrity-failure" {
    t.Fatalf("expected reserve integrity failure when FailureReserve > Budget, got %+v", clampedEvents)
  }

  // Record after trace root is removed exercises appendStructuredLocked IO failure cleanly.
  rmRoot := t.TempDir()
  rmSink := &Sink{RequireExistingDir: true}
  rmInv := rmSink.OpenFrom(rmRoot)
  if rmInv == nil {
    t.Fatal("rmSink failed to open")
  }
  if err := os.RemoveAll(rmRoot); err != nil {
    t.Fatal(err)
  }
  rmInv.Record("after-root-removed", 1, map[string]any{"k": "v"})
  if rmSink.BytesWritten() != 0 {
    t.Fatalf("BytesWritten after failed append = %d, want 0", rmSink.BytesWritten())
  }

  // Top-level BeginCommand and Program are no-ops when TTSC_E2E_TRACE is unset.
  t.Setenv(EnvVar, "")
  if BeginCommand(nil, "Run") != nil {
    t.Fatal("BeginCommand must return nil when TTSC_E2E_TRACE is unset")
  }
  Program("program-construction", "unit", "disabled", false, clamped)
}
