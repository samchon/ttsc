package linthost

import (
  "os"

  "github.com/samchon/ttsc/packages/ttsc/driver/e2etrace"
)

// lintTraceSource opens schema-v1 trace invocations through the shared
// driver/e2etrace.Sink, requiring an existing absolute trace root directory.
type lintTraceSource struct {
  sink e2etrace.Sink
}

// newLintTraceSource constructs an initialized trace source whose sink requires
// an existing absolute trace root directory without mutating fields during opens.
func newLintTraceSource() *lintTraceSource {
  return &lintTraceSource{
    sink: e2etrace.Sink{RequireExistingDir: true},
  }
}

// lintTraces is the process-wide opt-in trace source.
var lintTraces = *newLintTraceSource()

// lintTraceInvocation correlates actual observations of one loader invocation.
// It delegates JSONL serialization, byte budgeting, exclusive payload capture
// and bounded integrity failures to driver/e2etrace.Invocation.
type lintTraceInvocation struct {
  inner *e2etrace.Invocation
}

// newLintTraceInvocation allocates identity only when TTSC_E2E_TRACE points to
// an existing absolute directory. Unset activation performs no filesystem IO.
func newLintTraceInvocation() *lintTraceInvocation {
  return lintTraces.invocation(os.Getenv(e2etrace.EnvVar))
}

// invocation allocates the next identity below root. An empty, relative,
// non-directory or mismatched root disables tracing and returns nil.
func (source *lintTraceSource) invocation(root string) *lintTraceInvocation {
  inner := source.sink.OpenFrom(root)
  if inner == nil {
    return nil
  }
  return &lintTraceInvocation{inner: inner}
}

func (invocation *lintTraceInvocation) record(event string, data map[string]any) {
  if invocation == nil || invocation.inner == nil {
    return
  }
  pid := os.Getpid()
  if actual, ok := data["pid"].(int); ok {
    pid = actual
  }
  invocation.inner.Record(event, pid, data)
}

func (invocation *lintTraceInvocation) capture(label string, body []byte) map[string]any {
  if invocation == nil || invocation.inner == nil {
    return nil
  }
  res := invocation.inner.Capture(label, body, 0)
  metadata := map[string]any{
    "length":  res.Length,
    "outcome": string(res.Outcome),
  }
  if res.Path != "" {
    metadata["path"] = res.Path
  }
  if res.Outcome == e2etrace.CaptureIOFailed {
    metadata["written"] = res.Written
    if res.Err != nil {
      metadata["error"] = res.Err.Error()
    }
  }
  if res.Outcome == e2etrace.CaptureTooLarge || res.Outcome == e2etrace.CaptureIOFailed {
    invocation.inner.RecordIntegrityFailure(map[string]any{
      "operation": "payload-capture",
      "payload":   metadata,
    })
  }
  return metadata
}
