package evidence

import (
  "os"
  "os/exec"
  "sync"
  "syscall"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
  "github.com/samchon/ttsc/packages/ttsc/driver/e2etrace"
)

const evidenceTraceLimit = e2etrace.DefaultBudget
const evidenceTraceFailureReserve int64 = 4096

// evidenceBridgeTrace pairs one actual lookup with its subsequent Run/parse.
// It delegates JSONL writing, budget accounting, and exclusive payload capture
// to the shared driver/e2etrace Sink.
type evidenceBridgeTrace struct {
  invocation *e2etrace.Invocation
  kind       string
}

// evidenceTraceSink owns one private opt-in e2etrace.Sink for bridge calls.
type evidenceTraceSink struct {
  once sync.Once
  sink e2etrace.Sink
}

// open allocates an invocation only when the coordinator opted in before the
// first request. The sink locks its directory on first open so later
// environment edits cannot split one writer's budget. A nil sink observes
// nothing.
func (sink *evidenceTraceSink) open(kind string) *evidenceBridgeTrace {
  if sink == nil {
    return nil
  }
  sink.once.Do(func() {
    if sink.sink.Budget <= 0 {
      sink.sink.Budget = evidenceTraceLimit
    }
    if sink.sink.FailureReserve <= 0 {
      sink.sink.FailureReserve = evidenceTraceFailureReserve
    }
    sink.sink.RequireExistingDir = true
  })
  invocation := sink.sink.Open()
  if invocation == nil {
    return nil
  }
  return &evidenceBridgeTrace{invocation: invocation, kind: kind}
}

// record appends one observed event, with failures reported only to the trace.
// The caller's actual values are serialized, never generated as an oracle.
func (trace *evidenceBridgeTrace) record(event string, pid int, data map[string]any) {
  if trace == nil || trace.invocation == nil {
    return
  }
  trace.invocation.Record(event, pid, data)
}

// capture saves exactly the existing bounded stdout bytes, not reconstructed
// JSON. A product overflow makes the observation too-large even if its buffered
// prefix was saved; it cannot serve as a complete wire oracle.
func (trace *evidenceBridgeTrace) capture(content []byte, productLimit int, exceeded bool) map[string]any {
  payload := content
  if payload == nil {
    // Non-nil empty slice still charges one file identity against the sink's
    // budget, preventing unbounded empty payload files after exhaustion.
    payload = []byte{}
  }
  captured := trace.invocation.Capture("stdout", payload, productLimit)
  outcome := captured.Outcome
  if outcome == e2etrace.CaptureComplete && exceeded {
    outcome = e2etrace.CaptureTooLarge
  }
  metadata := map[string]any{
    "observedByteLength": len(content),
    "capture":            string(outcome),
    "bufferedOnly":       true,
  }
  if captured.Path != "" {
    metadata["path"] = captured.Path
  }
  if captured.Err != nil {
    metadata["error"] = captured.Err.Error()
  }
  switch {
  case captured.Outcome == e2etrace.CaptureTooLarge:
    trace.invocation.RecordIntegrityFailure(map[string]any{
      "bridge":    trace.kind,
      "operation": "stdout-capture",
      "error":     "Evidence trace payload budget exceeded",
    })
  case captured.Outcome == e2etrace.CaptureIOFailed || exceeded:
    trace.invocation.RecordIntegrityFailure(map[string]any{
      "bridge":    trace.kind,
      "operation": "stdout-capture",
      "capture":   metadata,
    })
  }
  return metadata
}

// attempt observes the actual prepared command without changing its streams
// or executable. The timestamp is a lower call bound, not an OS spawn time.
func (trace *evidenceBridgeTrace) attempt(command *exec.Cmd) time.Time {
  if trace == nil {
    return time.Time{}
  }
  lower := time.Now().UTC()
  trace.record("process-attempt", 0, map[string]any{
    "bridge": trace.kind, "argv": command.Args, "cwd": command.Dir,
    "executable": command.Path, "startLowerBound": lower.Format(time.RFC3339Nano),
    "started": false, "observation": "before-Cmd.Run",
  })
  return lower
}

// preparationFailure records a real failure before any Run was attempted.
// Missing stdout is absence, not an invented empty JSON response.
func (trace *evidenceBridgeTrace) preparationFailure(err error) {
  if trace == nil {
    return
  }
  trace.record("bridge-result", os.Getpid(), map[string]any{
    "bridge": trace.kind, "nativeLookup": true, "preparationError": err.Error(),
    "stdout":           map[string]any{"capture": "absent", "observedByteLength": 0},
    "unmarshalOutcome": "not-attempted", "runAttempted": false,
  })
}

// result observes completed Run and unmarshal boundaries. The stdout capture
// is the original buffered slice; outcome IDs come only from successful actual
// native unmarshal.
func (trace *evidenceBridgeTrace) result(command *exec.Cmd, stdout *childprocess.Buffer, stderr *childprocess.Buffer,
  start time.Time, end time.Time, runErr error, parseOutcome string, parseErr error,
  documents []string, problems []string,
) {
  if trace == nil {
    return
  }
  pid := 0
  if command.Process != nil {
    pid = command.Process.Pid
  }
  var status *int
  var signal any
  var signalNumber any
  signalObserved := false
  processState := ""
  if command.ProcessState != nil {
    value := command.ProcessState.ExitCode()
    status = &value
    processState = command.ProcessState.String()
    if state, ok := command.ProcessState.Sys().(interface {
      Signaled() bool
      Signal() syscall.Signal
    }); ok {
      signalObserved = true
      if state.Signaled() {
        signal = state.Signal().String()
        signalNumber = int(state.Signal())
      }
    }
  }
  message := ""
  if runErr != nil {
    message = runErr.Error()
  }
  trace.record("process-result", pid, map[string]any{
    "bridge": trace.kind, "argv": command.Args, "cwd": command.Dir, "executable": command.Path,
    "started": command.Process != nil, "exitObserved": command.ProcessState != nil,
    "status": status, "signal": signal, "signalNumber": signalNumber, "signalObserved": signalObserved,
    "nativeProcessState": processState, "error": message, "join": "Cmd.Run-return",
    "startLowerBound": start.Format(time.RFC3339Nano), "startUpperBound": end.Format(time.RFC3339Nano),
    "stdoutLimitExceeded": stdout.Exceeded, "stderrLimitExceeded": stderr.Exceeded,
  })
  metadata := map[string]any{"capture": "absent", "observedByteLength": 0}
  if command.Process != nil {
    metadata = trace.capture(stdout.Bytes(), stdout.Limit, stdout.Exceeded)
  }
  message = ""
  if parseErr != nil {
    message = parseErr.Error()
  }
  trace.record("bridge-result", os.Getpid(), map[string]any{
    "bridge": trace.kind, "nativeLookup": true,
    "runAttempted": true,
    "stdout":       metadata, "unmarshalOutcome": parseOutcome, "unmarshalError": message,
    "documentIds": documents, "problemIds": problems,
  })
}
