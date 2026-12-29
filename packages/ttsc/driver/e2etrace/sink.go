package e2etrace

import (
  "encoding/json"
  "errors"
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "strconv"
  "time"
)

// CaptureOutcome classifies the result of capturing one raw payload file.
//
// @evidence contracts/common.md#principled-implementation Distinct constants separate complete raw capture from absent input, size/budget refusal and filesystem IO failure.
// @evidence contracts/common.md#clear-and-simple-design Named string constants preserve the schema-v1 capture statuses shared across native hosts.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Statuses represent real capture outcomes without collapsing failures into complete or absent states.
// @evidence contracts/common.md#meaningful-documentation Native prose identifies the capture-outcome vocabulary.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Pure string enum with no OS boundary.
// @evidenceExclude contracts/performance.md#efficient-algorithms Type declaration performs no runtime work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Type declaration shares no computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Type declaration retains no resources.
type CaptureOutcome string

const (
  // CaptureComplete reports that all supplied bytes were written and closed.
  CaptureComplete CaptureOutcome = "complete"

  // CaptureAbsent reports that no payload slice was supplied (nil body).
  CaptureAbsent CaptureOutcome = "absent"

  // CaptureTooLarge reports that the payload exceeded the per-payload limit or
  // the sink's remaining byte budget.
  CaptureTooLarge CaptureOutcome = "too-large"

  // CaptureIOFailed reports that creating, writing or closing the payload file
  // failed.
  CaptureIOFailed CaptureOutcome = "IO-failed"
)

// CaptureResult describes one raw payload capture attempt.
//
// @evidence contracts/common.md#principled-implementation Carries the basename, observed length, written byte count, explicit outcome and underlying IO error without synthesizing missing bytes.
// @evidence contracts/common.md#clear-and-simple-design Small value struct allows callers (such as lint and evidence hosts) to format their domain-specific event fields without duplicating budget or exclusive-file logic.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Separates actual written bytes and IO error from requested length.
// @evidence contracts/common.md#meaningful-documentation Field comments state units and presence semantics.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Basenames and counts carry no OS-specific assumptions.
// @evidenceExclude contracts/performance.md#efficient-algorithms Value type performs no runtime work.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Value type shares no computation.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Caller owns the returned struct; no handle survives Capture.
type CaptureResult struct {
  // Path is the writer-owned payload basename inside the trace directory when
  // a file creation was attempted.
  Path string

  // Length is the length in bytes of the supplied payload slice.
  Length int

  // Written is the number of bytes actually written before close.
  Written int

  // Outcome classifies whether capture succeeded, was absent, exceeded budget
  // or failed IO.
  Outcome CaptureOutcome

  // Err holds the underlying filesystem error when Outcome is CaptureIOFailed.
  Err error
}

// Invocation correlates schema-v1 trace events and raw payload captures for one
// caller operation on an owning Sink. A nil Invocation is disabled and safe to
// call.
//
// @evidence contracts/common.md#principled-implementation Each invocation pairs one monotonic ordinal with its owning Sink so sibling native hosts correlate process, bridge and config-loader events under one schema-v1 writer.
// @evidence contracts/common.md#clear-and-simple-design Nil-safe methods Record, RecordIntegrityFailure and Capture eliminate duplicated JSONL writers in lint and evidence hosts.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Never alters product results or protocol streams; sink failures emit bounded integrity events or remain missing evidence.
// @evidence contracts/common.md#meaningful-documentation Native prose states nil safety, correlation scope and non-interference.
// @evidence contracts/portability.md#os-neutral-implementation Delegates native file append and exclusive payload creation to Sink without platform separator literals.
// @evidenceExclude contracts/performance.md#efficient-algorithms Value struct owns only references to Sink and scalar identifiers; methods own per-call encoding and IO.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Correlates one distinct runtime invocation rather than sharing cached work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains only a pointer to the caller-owned Sink and two small identifiers; acquires no file handles or goroutines.
type Invocation struct {
  sink    *Sink
  ordinal uint64
  id      string
}

// Open opens a new Invocation on s using the TTSC_E2E_TRACE environment
// variable. Returns nil when tracing is unset, relative or unavailable.
//
// @evidence contracts/common.md#principled-implementation Delegates to OpenFrom with the single declared EnvVar channel.
// @evidence contracts/common.md#clear-and-simple-design One call gives sibling hosts opt-in invocation allocation without duplicating env parsing.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Unset or invalid env produces nil without IO or fallback paths.
// @evidence contracts/common.md#meaningful-documentation Native prose specifies env source and nil return when disabled.
// @evidence contracts/portability.md#os-neutral-implementation Reads EnvVar via os.Getenv and validates absolute paths via Sink.OpenFrom.
// @evidence contracts/performance.md#efficient-algorithms Unset env performs one os.Getenv check with zero filesystem IO or allocation.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each invocation receives a distinct ordinal.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Returns a short-lived Invocation value; Sink owns its scalar identity.
func (w *Sink) Open() *Invocation {
  return w.OpenFrom(os.Getenv(EnvVar))
}

// OpenFrom opens a new Invocation on s anchored at root. The first valid root
// locks the sink's directory and random process nonce; empty, relative or
// mismatched roots return nil without creating files.
//
// @evidence contracts/common.md#principled-implementation Validates absolute root (and directory existence when RequireExistingDir is set) once under the sink mutex, preventing later root changes from splitting one writer's byte budget.
// @evidence contracts/common.md#clear-and-simple-design Allows callers and unit tests to pass an explicit trace root without mutating process-wide globals.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Rejects empty, relative and mismatched roots rather than falling back to cwd or a guessed temp directory.
// @evidence contracts/common.md#meaningful-documentation Native prose states first-root locking and disabled return semantics.
// @evidence contracts/portability.md#os-neutral-implementation Uses filepath.IsAbs and os.Stat to observe native path and directory capabilities.
// @evidence contracts/performance.md#efficient-algorithms Disabled calls return immediately without locking or IO; enabled calls acquire one mutex-protected ordinal.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Allocates a fresh ordinal per actual invocation.
// @evidence contracts/performance.md#bound-retention-and-release-resources No file handle is opened here; only Sink's root/nonce and scalar counters persist.
func (w *Sink) OpenFrom(root string) *Invocation {
  if w == nil || root == "" || !filepath.IsAbs(root) {
    return nil
  }
  w.mu.Lock()
  defer w.mu.Unlock()
  if !w.openLocked(root) {
    return nil
  }
  w.ordinal++
  return &Invocation{
    sink:    w,
    ordinal: w.ordinal,
    id:      w.instance + ":" + strconv.FormatUint(w.ordinal, 10),
  }
}

// ID returns the schema-v1 invocation identifier ("<instance>:<ordinal>"), or
// "" for a nil Invocation.
//
// @evidence contracts/common.md#principled-implementation Exposes the exact invocation token recorded in JSONL events.
// @evidence contracts/common.md#clear-and-simple-design Nil-safe getter avoids duplicating ID formatting in callers.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Returns the real sink-assigned ID without fabrication.
// @evidence contracts/common.md#meaningful-documentation Native prose states format and nil behavior.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Pure string accessor.
// @evidence contracts/performance.md#efficient-algorithms Constant-time field read with zero allocations.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Simple field accessor.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no resources.
func (inv *Invocation) ID() string {
  if inv == nil {
    return ""
  }
  return inv.id
}

// Ordinal returns the 1-based monotonic invocation ordinal on the owning Sink,
// or 0 for a nil Invocation.
//
// @evidence contracts/common.md#principled-implementation Exposes the sink-assigned ordinal used to correlate events and payload files.
// @evidence contracts/common.md#clear-and-simple-design Nil-safe scalar accessor.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Returns the actual assigned ordinal.
// @evidence contracts/common.md#meaningful-documentation Native prose states 1-based range and nil behavior.
// @evidenceExclude contracts/portability.md#os-neutral-implementation Pure integer accessor.
// @evidence contracts/performance.md#efficient-algorithms Constant-time field read with zero allocations.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Simple field accessor.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains no resources.
func (inv *Invocation) Ordinal() uint64 {
  if inv == nil {
    return 0
  }
  return inv.ordinal
}

// Record appends one schema-v1 event to the sink's JSONL stream. It shallowly
// copies data to attach writerRuntime without mutating the caller's map. If
// marshaling, the regular byte budget or file IO fails, it attempts one bounded
// "trace-integrity-failure" event inside FailureReserve without returning an
// error to product code.
//
// @evidence contracts/common.md#principled-implementation Serializes sequence numbers, writerRuntime tagging, byte-budget admission and bounded failure reporting under one mutex so partial or over-budget traces cannot look complete.
// @evidence contracts/common.md#clear-and-simple-design One shared JSONL append method serves both lint and evidence hosts without duplicating envelope or budget logic.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Never alters caller maps, protocol streams or product errors; sink failure is recorded explicitly as trace-integrity-failure.
// @evidence contracts/common.md#meaningful-documentation Native prose states non-mutation of data, budget enforcement and bounded failure fallback.
// @evidence contracts/portability.md#os-neutral-implementation Uses native O_APPEND file writes and filepath.Join without shell or case assumptions.
// @evidence contracts/performance.md#efficient-algorithms Transient shallow copy and JSON marshal scale linearly with data bytes; no event history is retained.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each call logs a distinct runtime observation.
// @evidence contracts/performance.md#bound-retention-and-release-resources Opens and closes the append file on every write; total bytes stay bounded by Sink.Budget.
func (inv *Invocation) Record(event string, pid int, data map[string]any) {
  defer func() { _ = recover() }()
  if inv == nil || inv.sink == nil {
    return
  }
  w := inv.sink
  w.mu.Lock()
  defer w.mu.Unlock()
  if err := w.appendStructuredLocked(inv.id, event, pid, data, false); err != nil && event != "trace-integrity-failure" {
    _ = w.appendStructuredLocked(inv.id, "trace-integrity-failure", os.Getpid(), map[string]any{
      "operation":   "event-append",
      "failedEvent": event,
      "error":       err.Error(),
    }, true)
  }
}

// RecordIntegrityFailure appends one "trace-integrity-failure" event using the
// sink's FailureReserve budget so callers can surface capture or overflow
// integrity defects after the ordinary byte budget ends.
//
// @evidence contracts/common.md#principled-implementation Uses the reserved tail of Sink.Budget so integrity failures remain recordable when regular event capacity is spent.
// @evidence contracts/common.md#clear-and-simple-design Allows callers with domain-specific failure metadata (such as bridge kind or product buffer overflow) to emit integrity records through the same bounded sink.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Still enforces the hard Budget ceiling and never recurses or mutates product replies.
// @evidence contracts/common.md#meaningful-documentation Native prose specifies reserve-budget admission and caller use cases.
// @evidence contracts/portability.md#os-neutral-implementation Delegates native file append to Sink.
// @evidence contracts/performance.md#efficient-algorithms Encodes and appends one bounded JSONL line with no retained history.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Records a concrete integrity failure event.
// @evidence contracts/performance.md#bound-retention-and-release-resources Opens and closes the sink file per call and stays strictly within Sink.Budget.
func (inv *Invocation) RecordIntegrityFailure(data map[string]any) {
  defer func() { _ = recover() }()
  if inv == nil || inv.sink == nil {
    return
  }
  w := inv.sink
  w.mu.Lock()
  defer w.mu.Unlock()
  _ = w.appendStructuredLocked(inv.id, "trace-integrity-failure", os.Getpid(), data, true)
}

// Capture saves raw payload bytes to an exclusively created file named
// "<pid>-<instance>-<ordinal>-<label>.bin" inside the sink directory. A nil
// body returns CaptureAbsent without writing. A body exceeding min(limit,
// DefaultPayloadLimit) or the sink's remaining regular budget returns
// CaptureTooLarge without writing; non-nil empty payloads still charge 1 byte
// against the budget so unlimited empty files cannot bypass budget exhaustion.
// When limit <= 0, DefaultPayloadLimit applies.
//
// @evidence contracts/common.md#principled-implementation Exclusive O_EXCL creation prevents overwriting earlier evidence, full write+close verification is required for CaptureComplete, and non-nil empty bodies charge 1 byte so exhausted budgets cannot create unbounded empty files.
// @evidence contracts/common.md#clear-and-simple-design Returns a structured CaptureResult so callers attach their own metadata fields and integrity failure payloads without duplicating file creation or budget checks.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Writes exact caller bytes without reconstructing JSON or turning partial/budget-refused captures into complete status.
// @evidence contracts/common.md#meaningful-documentation Native prose states filename format, nil-vs-empty handling, limit default and 1-byte empty-file charge.
// @evidence contracts/portability.md#os-neutral-implementation Writes uninterpreted bytes to a helper-owned basename via filepath.Join and os.OpenFile(O_CREATE|O_EXCL).
// @evidence contracts/performance.md#efficient-algorithms Writes the caller slice once without copying payload bytes; cost is linear in len(body) and bounded by DefaultPayloadLimit and Sink.Budget.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each invocation owns its distinct captured payload file.
// @evidence contracts/performance.md#bound-retention-and-release-resources Closes every created payload file before returning and enforces both per-payload and total Sink.Budget caps; saved files transfer to the coordinator.
func (inv *Invocation) Capture(label string, body []byte, limit int) CaptureResult {
  if inv == nil || inv.sink == nil || body == nil {
    return CaptureResult{Outcome: CaptureAbsent}
  }
  result := CaptureResult{Length: len(body)}
  maxPayload := DefaultPayloadLimit
  if limit > 0 && limit < maxPayload {
    maxPayload = limit
  }
  w := inv.sink
  w.mu.Lock()
  defer w.mu.Unlock()
  charge := int64(len(body))
  if charge == 0 {
    charge = 1
  }
  regularLimit := w.budgetLimit() - w.reserveLimit()
  if w.root == "" || len(body) > maxPayload || charge > regularLimit-w.bytes {
    result.Outcome = CaptureTooLarge
    return result
  }
  filename := fmt.Sprintf("%d-%s-%d-%s.bin", os.Getpid(), w.instance, inv.ordinal, label)
  result.Path = filename
  file, err := os.OpenFile(filepath.Join(w.root, filename), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
  if err != nil {
    result.Outcome = CaptureIOFailed
    result.Err = err
    return result
  }
  written, writeErr := file.Write(body)
  closeErr := file.Close()
  if written > 0 {
    w.bytes += int64(written)
  } else {
    w.bytes += charge
  }
  result.Written = written
  if err := errors.Join(writeErr, closeErr); err != nil {
    result.Outcome = CaptureIOFailed
    result.Err = err
    return result
  }
  result.Outcome = CaptureComplete
  return result
}

func (w *Sink) appendStructuredLocked(invocationID, event string, pid int, data map[string]any, useReserve bool) error {
  if w.root == "" {
    return errors.New("trace sink has no root")
  }
  w.sequence++
  observedData := make(map[string]any, len(data)+1)
  for key, value := range data {
    observedData[key] = value
  }
  observedData["writerRuntime"] = runtime.Version()
  line, err := json.Marshal(map[string]any{
    "schema":     1,
    "event":      event,
    "writerPid":  os.Getpid(),
    "instance":   w.instance,
    "sequence":   w.sequence,
    "at":         time.Now().UTC().Format(time.RFC3339Nano),
    "invocation": invocationID,
    "pid":        pid,
    "data":       observedData,
  })
  if err != nil {
    return err
  }
  line = append(line, '\n')
  limit := w.budgetLimit() - w.reserveLimit()
  if useReserve {
    limit = w.budgetLimit()
  }
  if int64(len(line)) > limit-w.bytes {
    return errors.New("writer output budget exceeded")
  }
  if err := w.appendLine(line); err != nil {
    return err
  }
  return nil
}
