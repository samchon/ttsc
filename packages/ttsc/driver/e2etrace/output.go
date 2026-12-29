package e2etrace

import (
  "crypto/sha256"
  "errors"
  "fmt"
  "os"
  "path/filepath"
  "strings"
)

// Output preserves the caller's already captured stdout/stderr under the same
// actual Cmd invocation. It does not consume streams, reread files, or run a
// child. Truncation stays explicit; an observer failure leaves missing evidence
// and never changes the original command result.
//
// @evidence contracts/common.md#principled-implementation The Cmd owner supplies its retained output buffers after the actual Run result; the same invocation, PID, argv and raw byte digests connect those buffers to the observed operation without inferring a new process or certifying uncaptured bytes.
// @evidence contracts/common.md#clear-and-simple-design Two bounded payload records use the existing writer; one output event retains their identities and each buffer's truncation flag beside the original command token.
// @evidence contracts/common.md#prohibited-implementation-shortcuts Neither output is replaced by a parsed reply or expected value. Missing capture, writer failure and truncation remain distinct from complete raw output, and the caller's result is untouched.
// @evidence contracts/common.md#meaningful-documentation The prose states actual caller-buffer ownership, same-invocation association, disabled behavior and limits rather than claiming child or descendant settlement.
// @evidence contracts/portability.md#os-neutral-implementation Native Cmd PID/argv/cwd and uninterpreted bytes pass through the existing sink; platform newline and signal differences are retained rather than normalized into a successful result.
// @evidence contracts/performance.md#efficient-algorithms Disabled capture performs no file IO or byte hashing. Enabled capture hashes and writes each supplied buffer once and the caller's buffers bound them, then encodes argv and fixed metadata. No stream or project is reread.
// @evidenceExclude contracts/performance.md#reuse-equivalent-work Each actual command owns distinct output; equal bytes from another command do not establish this invocation's result.
// @evidence contracts/performance.md#bound-retention-and-release-resources Payload files are exclusively created and closed by the existing 256MiB-budgeted writer. This method acquires no process or stream handle and retains no caller buffer after return; saved payloads transfer to the coordinator. Failure can leave partial evidence and does not claim automatic reclamation.
func (observation *Command) Output(stdout, stderr []byte, stdoutTruncated, stderrTruncated bool) {
  defer func() { _ = recover() }()
  if observation == nil || os.Getenv(EnvVar) == "" {
    return
  }
  data := map[string]any{"stdoutTruncated": stdoutTruncated, "stderrTruncated": stderrTruncated}
  pid := 0
  if observation.cmd.Process != nil {
    pid = observation.cmd.Process.Pid
  }
  for _, stream := range []struct {
    name string
    body []byte
  }{{"stdout", stdout}, {"stderr", stderr}} {
    raw, err := observation.sink.writePayload(observation.invocation, stream.name, stream.body)
    if err != nil {
      data["outcome"] = "capture-failed"
      data["error"] = err.Error()
      observation.sink.writeEvent("integrity-failure", observation.invocation, pid, observation.cmd.Args, observation.cmd.Dir, data, true)
      return
    }
    data[stream.name] = map[string]any{"raw": raw, "sha256": fmt.Sprintf("%x", sha256.Sum256(stream.body))}
  }
  data["outcome"] = "complete"
  if stdoutTruncated || stderrTruncated {
    data["outcome"] = "truncated"
  }
  observation.sink.writeEvent("process-output", observation.invocation, pid, observation.cmd.Args, observation.cmd.Dir, data, true)
}

// writeExclusivePayload creates one new file in w.root with O_EXCL and writes
// body to it. Caller must hold w.mu.
func (w *Sink) writeExclusivePayload(filename string, body []byte) (int, error) {
  file, err := os.OpenFile(filepath.Join(w.root, filename), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o600)
  if err != nil {
    return 0, err
  }
  written, writeErr := file.Write(body)
  closeErr := file.Close()
  return written, errors.Join(writeErr, closeErr)
}

// writePayload gives one captured stream a file of its own beside the events.
// The caller's buffers bound the bytes; a failure leaves the file incomplete.
func (w *Sink) writePayload(invocation, stream string, body []byte) (map[string]any, error) {
  w.mu.Lock()
  defer w.mu.Unlock()
  if w.failed || w.root == "" || os.Getenv(EnvVar) != w.root ||
    w.bytes+int64(len(body)) > w.budgetLimit()-w.reserveLimit() {
    return nil, errors.New("payload writer unavailable or over budget")
  }
  filename := fmt.Sprintf("%d-%s-%s-%s.bin", os.Getpid(), w.instance, invocation[strings.LastIndexByte(invocation, '-')+1:], stream)
  written, err := w.writeExclusivePayload(filename, body)
  w.bytes += int64(written)
  if err != nil {
    return nil, fmt.Errorf("payload stopped after %d of %d bytes: %w", written, len(body), err)
  }
  return map[string]any{"path": filename, "bytes": written}, nil
}
