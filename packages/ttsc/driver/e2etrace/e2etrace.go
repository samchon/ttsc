// Package e2etrace records opt-in observations without changing product replies.
// Its coordinator owns an existing absolute TTSC_E2E_TRACE scratch directory;
// unavailable sinks leave missing evidence, never a successful measurement.
package e2etrace

import (
  "crypto/rand"
  "encoding/hex"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "runtime"
  "strings"
  "sync"
  "syscall"
  "time"
)

// EnvVar names the opt-in environment variable that points to the coordinator's
// existing absolute trace scratch directory.
const EnvVar = "TTSC_E2E_TRACE"

// DefaultBudget bounds the total bytes one sink writes across its event stream
// and captured payloads, including DefaultFailureReserve.
const DefaultBudget int64 = 256 * 1024 * 1024

// DefaultFailureReserve reserves space at the end of a sink's byte budget so an
// integrity-failure record can still be appended after the ordinary budget ends.
const DefaultFailureReserve int64 = 1024 * 1024

// DefaultPayloadLimit bounds any single captured payload file.
const DefaultPayloadLimit = 64 * 1024 * 1024

// Command relates observations of one owned Cmd. It retains no process handle
// beyond the caller's existing Cmd reference and never runs or waits for it.
//
// @evidence contracts/common.md#principled-implementation The invocation identifies actual caller operations, not a synthetic child; the Cmd remains its original owner's responsibility.
// @evidence contracts/common.md#clear-and-simple-design Selected arguments, operation and call-bound time travel together with the existing Cmd reference.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No foreign method is replaced and no guessed PID or exact OS start time is represented.
// @evidence contracts/common.md#meaningful-documentation The comment states observation-only ownership and the absence of process lifecycle actions.
// @evidence contracts/portability.md#os-neutral-implementation Cmd supplies native argv, explicit directory and actual Process/ProcessState without platform-derived capability assumptions.
// @evidenceExclude contracts/performance.md#efficient-algorithms This value carries observations; BeginCommand, Result and Output own their respective metadata and captured-byte encoding.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This value does not establish computation equivalence.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The original caller owns the Cmd and discards this observation with that lifecycle; no independent task is acquired.
type Command struct {
  cmd        *exec.Cmd
  invocation string
  method     string
  owner      string
  lower      time.Time
  sink       *Sink
}

// BeginCommand observes the selected call before its original method executes.
// An empty/unset opt-in produces no event or filesystem IO. A failed sink is
// not reported through the product's stderr, return values or protocol streams.
// An optional single owner label identifies the coordinator's callsite; it
// changes observation data only, without changing executable selection.
//
// @evidence contracts/common.md#principled-implementation A call-local token and timestamp bound precede the original Cmd method; selected argv/directory are not substituted for executable identity.
// @evidence contracts/common.md#clear-and-simple-design One nullable observation token is returned to the owning callsite; an optional single owner label ties actual command observations to the coordinator's declared boundary.
// @evidence contracts/common.md#prohibited-implementation-shortcuts The opt-in is the approved observation boundary, not a product behavior branch or fixture-specific result.
// @evidence contracts/common.md#meaningful-documentation Native prose states disabled IO and failure isolation, with separate acknowledgment tags.
// @evidence contracts/portability.md#os-neutral-implementation Absolute native scratch paths and os/exec argument representation are preserved; an empty Cmd.Dir records inherited-directory intent.
// @evidence contracts/performance.md#efficient-algorithms Disabled calls inspect only the opt-in value. Enabled calls add cold entropy/nonce acquisition, mutex admission, argv/path/owner JSON encoding and native append/close; temporary encoding follows metadata text before the writer budget is checked.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each actual invocation receives a distinct ordinal instead of reusing an event.
// @evidence contracts/performance.md#bound-retention-and-release-resources The sink serializes append/close operations and caps written bytes at 256MiB including reserved failure space, not encoding memory or child lifetime. One root/nonce and scalar counters persist for the process lifetime; the token transfers to the Cmd owner, without acquiring its child. Unwritable or partially written sinks leave missing/invalid evidence for the coordinator rather than product errors.
func BeginCommand(cmd *exec.Cmd, method string, owner ...string) (observation *Command) {
  return writer.beginCommand(cmd, method, owner...)
}

func (w *Sink) beginCommand(cmd *exec.Cmd, method string, owner ...string) (observation *Command) {
  defer func() { _ = recover() }()
  invocation := w.nextInvocation(os.Getenv(EnvVar))
  if invocation == "" {
    return nil
  }
  observation = &Command{cmd: cmd, invocation: invocation, method: method, lower: time.Now(), sink: w}
  if len(owner) == 1 {
    observation.owner = owner[0]
  }
  observation.emit("process-attempt", nil, time.Time{})
  return observation
}

// BeginWait starts the Wait call bounds on the original invocation. It neither
// waits nor interprets an earlier Start return as child/descendant settlement.
//
// @evidence contracts/common.md#principled-implementation The resident owner retains one invocation across its explicit Start and later Wait.
// @evidence contracts/common.md#clear-and-simple-design Only the observed method and lower bound change.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No synthetic process or successful join is manufactured.
// @evidence contracts/common.md#meaningful-documentation The prose distinguishes call bounds from lifecycle settlement.
// @evidence contracts/portability.md#os-neutral-implementation The existing native Cmd representation and absolute scratch sink are passed through the shared event writer; no new directory or process identity is invented.
// @evidence contracts/performance.md#efficient-algorithms Token updates are fixed-field work; enabled emission additionally encodes its selected argv/path text.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This method labels an actual new Wait attempt, not reusable work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The existing caller retains the same token and owns its Cmd.
func (observation *Command) BeginWait() {
  defer func() { _ = recover() }()
  if observation == nil {
    return
  }
  observation.method = "Wait"
  observation.lower = time.Now()
  observation.emit("process-attempt", nil, time.Time{})
}

// Result observes the unchanged method's return. ProcessState and the returned
// error are separate: context/pipe errors can coexist with a successful exit.
// A successful explicit Start emits process-start; other returns emit result,
// never an invented exact start timestamp or descendant-close event.
//
// @evidence contracts/common.md#principled-implementation Actual Cmd.Process and ProcessState provide PID/exit observations while original returned errors remain independent data.
// @evidence contracts/common.md#clear-and-simple-design One emission distinguishes explicit Start from terminal method results without invoking a Cmd method.
// @evidence contracts/common.md#prohibited-implementation-shortcuts No inferred constructor/process totals or foreign method replacement is used.
// @evidence contracts/common.md#meaningful-documentation The prose states bounds, exit/error separation and missing descendant-close authority.
// @evidence contracts/portability.md#os-neutral-implementation Go ProcessState supplies actual exit code and native state text without assuming a Unix signal encoding on Windows.
// @evidence contracts/performance.md#efficient-algorithms Observed metadata and selected argument strings are encoded once per method return; child output is not copied here.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Recording a method result does not share its effects or establish reusable computation.
// @evidence contracts/performance.md#bound-retention-and-release-resources Emission opens/closes its own sink file; it does not close or retain the original process, streams or task.
func (observation *Command) Result(err error) {
  defer func() { _ = recover() }()
  if observation == nil {
    return
  }
  upper := time.Now()
  event := "process-result"
  if observation.method == "Start" && err == nil && observation.cmd.Process != nil {
    event = "process-start"
  }
  observation.emit(event, err, upper)
}

// Program records an actual driver construction or installation observation.
// Upstream CLI/LSP constructions outside these callsites are not counted, and
// reusedData does not mean that a returned new Program object is absent.
//
// @evidence contracts/common.md#principled-implementation Callers emit only at actual constructor return or field-installation boundaries, identifying origin and reused data independently.
// @evidence contracts/common.md#clear-and-simple-design Program observations use the same private sink but never change compiler payloads.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Events are not deduced from profile names, wrappers or elapsed time.
// @evidence contracts/common.md#meaningful-documentation The prose bounds the observed driver population and reuse interpretation.
// @evidence contracts/portability.md#os-neutral-implementation Writer PID/argv and an observed cwd value use native os APIs; cwd-query failure is represented separately.
// @evidence contracts/performance.md#efficient-algorithms Enabled emission encodes process argument/cwd text and fixed event data; disabled calls perform no file IO.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work This observation does not coordinate Program reuse.
// @evidence contracts/performance.md#bound-retention-and-release-resources The synchronous bounded sink retains only writer identity/counters; compiler ownership is unchanged.
func Program(event, origin, outcome string, reusedData bool, generation any) {
  writer.program(event, origin, outcome, reusedData, generation)
}

func (w *Sink) program(event, origin, outcome string, reusedData bool, generation any) {
  defer func() { _ = recover() }()
  invocation := w.nextInvocation(os.Getenv(EnvVar))
  if invocation == "" {
    return
  }
  cwd, err := os.Getwd()
  data := map[string]any{"origin": origin, "outcome": outcome, "reusedData": reusedData, "generation": fmt.Sprintf("%p", generation)}
  if err != nil {
    data["cwdError"] = err.Error()
  }
  w.writeEvent(event, invocation, os.Getpid(), os.Args, cwd, data, true)
}

func (observation *Command) emit(event string, err error, upper time.Time) {
  cmd := observation.cmd
  pid := 0
  if cmd.Process != nil {
    pid = cmd.Process.Pid
  }
  data := map[string]any{
    "method":             observation.method,
    "selectedExecutable": cmd.Path,
    "selectedPath":       cmd.Path,
    "argv":               cmd.Args,
    "started":            pid > 0,
    "exitObserved":       cmd.ProcessState != nil,
    "cwdInherited":       cmd.Dir == "",
    "startLowerBound":    observation.lower.UTC().Format(time.RFC3339Nano),
  }
  if observation.owner != "" {
    data["owner"] = observation.owner
  }
  if !upper.IsZero() {
    data["startUpperBound"] = upper.UTC().Format(time.RFC3339Nano)
    data["callDurationNs"] = upper.Sub(observation.lower).Nanoseconds()
  }
  if err != nil {
    data["error"] = err.Error()
  }
  if cmd.ProcessState != nil {
    data["status"] = cmd.ProcessState.ExitCode()
    data["exitCode"] = cmd.ProcessState.ExitCode()
    data["success"] = cmd.ProcessState.Success()
    data["nativeState"] = cmd.ProcessState.String()
    data["signal"] = nil
    data["signalObserved"] = false
    if state, ok := cmd.ProcessState.Sys().(interface {
      Signaled() bool
      Signal() syscall.Signal
    }); ok {
      data["signalObserved"] = true
      if state.Signaled() {
        data["signal"] = state.Signal().String()
      }
    }
  }
  observation.sink.writeEvent(event, observation.invocation, pid, cmd.Args, cmd.Dir, data, true)
}

// writer is the sink of this process for BeginCommand, Program and
// CompletionHintsPublication. Sibling modules and unit tests own their own
// Sink values.
var writer Sink

// Sink appends schema-v1 trace events and exclusive payload files below the
// absolute directory its first enabled use names. A zero Sink is ready to use
// with DefaultBudget and DefaultFailureReserve.
//
// @evidence contracts/common.md#principled-implementation One mutex-serialized writer owns per-process stream identity, monotonic sequence numbers, byte budget and failure-reserve accounting across ttsc and sibling plugin hosts.
// @evidence contracts/common.md#clear-and-simple-design Zero-value defaults serve standard hosts while Budget, FailureReserve and RequireExistingDir express real policy differences without duplicating writer code.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Disabled or unwritable sinks leave missing or integrity-failure evidence rather than modifying product behavior or fabricating complete traces.
// @evidence contracts/common.md#meaningful-documentation Native prose states zero-value readiness, byte budget, failure reserve and directory requirements.
// @evidence contracts/portability.md#os-neutral-implementation Native absolute paths and exclusive/append file flags operate identically across OSes without platform separator literals or case guesses.
// @evidence contracts/performance.md#efficient-algorithms Disabled calls check only the directory string; enabled writes encode one event or payload per append without retaining event history.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each observation records an actual runtime event rather than reusing cached results.
// @evidence contracts/performance.md#bound-retention-and-release-resources Every append and payload create closes its file handle before returning; total written bytes are capped by Budget and only scalar counters and the root/nonce strings persist for the sink's owner.
type Sink struct {
  // Budget caps total bytes written to the event stream and payload files,
  // including FailureReserve. Zero or negative defaults to DefaultBudget.
  Budget int64

  // FailureReserve reserves tail bytes of Budget for integrity-failure events.
  // Zero or negative defaults to DefaultFailureReserve.
  FailureReserve int64

  // RequireExistingDir requires root to already exist as a directory when the
  // sink initializes.
  RequireExistingDir bool

  mu       sync.Mutex
  root     string
  instance string
  ordinal  uint64
  sequence uint64
  bytes    int64
  failed   bool
}

func (w *Sink) budgetLimit() int64 {
  if w.Budget > 0 {
    return w.Budget
  }
  return DefaultBudget
}

func (w *Sink) reserveLimit() int64 {
  reserve := w.FailureReserve
  if reserve <= 0 {
    reserve = DefaultFailureReserve
  }
  limit := w.budgetLimit()
  if reserve > limit {
    return limit
  }
  return reserve
}

// BytesWritten returns the cumulative bytes written or charged to this sink.
//
// @evidence contracts/common.md#principled-implementation Reads the synchronized byte counter under the sink mutex so callers observe consistent budget usage.
// @evidence contracts/common.md#clear-and-simple-design Exposes the sink's scalar byte total without leaking internal lock or file state.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Returns the actual counter with no adjustment or synthetic cap.
// @evidence contracts/common.md#meaningful-documentation Native prose states what the counter measures.
// @evidenceExclude contracts/portability.md#os-neutral-implementation In-memory scalar read with no OS boundary.
// @evidence contracts/performance.md#efficient-algorithms Constant-time mutex read with zero allocations.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Reports current state rather than computing reusable work.
// @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Acquires no handles or memory beyond a transient mutex lock.
func (w *Sink) BytesWritten() int64 {
  if w == nil {
    return 0
  }
  w.mu.Lock()
  defer w.mu.Unlock()
  return w.bytes
}

func (w *Sink) openLocked(root string) bool {
  if w.instance == "" {
    if w.RequireExistingDir {
      info, err := os.Stat(root)
      if err != nil || !info.IsDir() {
        return false
      }
    }
    var nonce [16]byte
    if _, err := io.ReadFull(rand.Reader, nonce[:]); err != nil {
      return false
    }
    w.root = root
    w.instance = hex.EncodeToString(nonce[:])
  }
  return w.root == root && !w.failed
}

func (w *Sink) nextInvocation(root string) string {
  if w == nil || root == "" || !filepath.IsAbs(root) {
    return ""
  }
  w.mu.Lock()
  defer w.mu.Unlock()
  if !w.openLocked(root) {
    return ""
  }
  w.ordinal++
  return fmt.Sprintf("%d-%s-%d", os.Getpid(), w.instance, w.ordinal)
}

func (w *Sink) writeEvent(event, invocation string, pid int, argv []string, cwd string, data map[string]any, checkEnv bool) {
  w.mu.Lock()
  defer w.mu.Unlock()
  if w.failed || w.root == "" {
    return
  }
  if checkEnv && os.Getenv(EnvVar) != w.root {
    return
  }
  w.sequence++
  observedData := make(map[string]any, len(data)+1)
  for key, value := range data {
    observedData[key] = value
  }
  observedData["writerRuntime"] = runtime.Version()
  record := map[string]any{
    "schema": 1, "event": event, "writerPid": os.Getpid(), "instance": w.instance,
    "sequence": w.sequence, "at": time.Now().UTC().Format(time.RFC3339Nano),
    "invocation": w.instance + ":" + invocation[strings.LastIndexByte(invocation, '-')+1:],
    "pid":        pid, "argv": argv, "cwd": cwd, "data": observedData,
  }
  if lower, ok := observedData["startLowerBound"]; ok {
    record["startLowerBound"] = lower
  }
  if upper, ok := observedData["startUpperBound"]; ok {
    record["startUpperBound"] = upper
  }
  line, err := json.Marshal(record)
  if err != nil {
    w.failed = true
    return
  }
  line = append(line, '\n')
  if w.bytes+int64(len(line)) > w.budgetLimit()-w.reserveLimit() {
    w.failed = true
    w.appendFailure(record, "writer-budget-exceeded", nil)
    return
  }
  before := w.bytes
  if err := w.appendLine(line); err != nil {
    w.failed = true
    w.sequence++
    record["sequence"] = w.sequence
    var delimiter []byte
    if w.bytes > before && w.bytes < before+int64(len(line)) {
      // Keep the failed partial line invalid, but delimit the failure event.
      delimiter = []byte{'\n'}
    }
    w.appendFailure(record, "sink-io-failed", delimiter)
  }
}

// appendFailure replaces the event that could not be written by a short one
// that says why. The reserve of the budget holds it.
func (w *Sink) appendFailure(record map[string]any, outcome string, delimiter []byte) {
  record["event"] = "integrity-failure"
  record["at"] = time.Now().UTC().Format(time.RFC3339Nano)
  record["data"] = map[string]any{"outcome": outcome, "writerRuntime": runtime.Version()}
  record["argv"] = nil
  record["cwd"] = ""
  // Every value above can be encoded, and nothing is left to report a failure to.
  failure, _ := json.Marshal(record)
  _ = w.appendLine(append(append(delimiter, failure...), '\n'))
}

func (w *Sink) appendLine(line []byte) error {
  filename := filepath.Join(w.root, fmt.Sprintf("%d-%s.jsonl", os.Getpid(), w.instance))
  file, err := os.OpenFile(filename, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0o600)
  if err != nil {
    return err
  }
  n, writeErr := file.Write(line)
  w.bytes += int64(n)
  return errors.Join(writeErr, file.Close())
}
