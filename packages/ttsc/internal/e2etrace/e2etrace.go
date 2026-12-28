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
  sink       *traceWriter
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

func (w *traceWriter) beginCommand(cmd *exec.Cmd, method string, owner ...string) (observation *Command) {
  defer func() { _ = recover() }()
  invocation := w.nextInvocation()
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

func (w *traceWriter) program(event, origin, outcome string, reusedData bool, generation any) {
  defer func() { _ = recover() }()
  invocation := w.nextInvocation()
  if invocation == "" {
    return
  }
  cwd, err := os.Getwd()
  data := map[string]any{"origin": origin, "outcome": outcome, "reusedData": reusedData, "generation": fmt.Sprintf("%p", generation)}
  if err != nil {
    data["cwdError"] = err.Error()
  }
  w.writeEvent(event, invocation, os.Getpid(), os.Args, cwd, data)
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
  observation.sink.writeEvent(event, observation.invocation, pid, cmd.Args, cmd.Dir, data)
}

const writerBudget = 256 * 1024 * 1024
const failureReserve = 1024 * 1024

// writer is the sink of this process. Every other traceWriter belongs to a test.
var writer traceWriter

// traceWriter appends events to one file below the root its first use names.
type traceWriter struct {
  sync.Mutex
  root     string
  instance string
  ordinal  uint64
  sequence uint64
  bytes    int64
  failed   bool
}

func (w *traceWriter) nextInvocation() string {
  root := os.Getenv("TTSC_E2E_TRACE")
  if root == "" || !filepath.IsAbs(root) {
    return ""
  }
  w.Lock()
  defer w.Unlock()
  if w.instance == "" {
    var nonce [16]byte
    if _, err := io.ReadFull(rand.Reader, nonce[:]); err != nil {
      return ""
    }
    w.root = root
    w.instance = hex.EncodeToString(nonce[:])
  }
  if w.root != root || w.failed {
    return ""
  }
  w.ordinal++
  return fmt.Sprintf("%d-%s-%d", os.Getpid(), w.instance, w.ordinal)
}

func (w *traceWriter) writeEvent(event, invocation string, pid int, argv []string, cwd string, data map[string]any) {
  w.Lock()
  defer w.Unlock()
  if w.failed || w.root == "" || os.Getenv("TTSC_E2E_TRACE") != w.root {
    return
  }
  w.sequence++
  data["writerRuntime"] = runtime.Version()
  record := map[string]any{
    "schema": 1, "event": event, "writerPid": os.Getpid(), "instance": w.instance,
    "sequence": w.sequence, "at": time.Now().UTC().Format(time.RFC3339Nano),
    "invocation": w.instance + ":" + invocation[strings.LastIndexByte(invocation, '-')+1:],
    "pid":        pid, "argv": argv, "cwd": cwd, "data": data,
  }
  if lower, ok := data["startLowerBound"]; ok {
    record["startLowerBound"] = lower
  }
  if upper, ok := data["startUpperBound"]; ok {
    record["startUpperBound"] = upper
  }
  line, err := json.Marshal(record)
  if err != nil {
    w.failed = true
    return
  }
  line = append(line, '\n')
  if w.bytes+int64(len(line)) > writerBudget-failureReserve {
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
func (w *traceWriter) appendFailure(record map[string]any, outcome string, delimiter []byte) {
  record["event"] = "integrity-failure"
  record["at"] = time.Now().UTC().Format(time.RFC3339Nano)
  record["data"] = map[string]any{"outcome": outcome, "writerRuntime": runtime.Version()}
  record["argv"] = nil
  record["cwd"] = ""
  // Every value above can be encoded, and nothing is left to report a failure to.
  failure, _ := json.Marshal(record)
  _ = w.appendLine(append(append(delimiter, failure...), '\n'))
}

func (w *traceWriter) appendLine(line []byte) error {
  filename := filepath.Join(w.root, fmt.Sprintf("%d-%s.jsonl", os.Getpid(), w.instance))
  file, err := os.OpenFile(filename, os.O_WRONLY|os.O_CREATE|os.O_APPEND, 0600)
  if err != nil {
    return err
  }
  n, writeErr := file.Write(line)
  w.bytes += int64(n)
  return errors.Join(writeErr, file.Close())
}
