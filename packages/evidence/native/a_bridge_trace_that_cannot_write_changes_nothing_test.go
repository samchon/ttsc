package evidence

import (
  "os"
  "path/filepath"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/e2etrace"
)

/**
 * Verifies a trace that cannot open or write reports nothing false, and that
 * one which can still write tells what it lost.
 *
 * Observation is optional. A trace that failed the graph would change what it
 * observes, and one that lost an event in silence would prove less than it
 * claims.
 *
 * 1. Open a trace for no folder, a relative one and a missing one.
 * 2. Record a value that JSON cannot hold and capture an output beyond the product limit.
 * 3. Record an event on a sink with zero regular budget and reserved failure space.
 * 4. Remove the trace folder and record again without recreating it.
 *
 * @evidence contracts/testing.md#behavioral-verification evidenceTraceSink.open answers for each folder, and record and capture write to a stream that the case reads.
 * @evidence contracts/testing.md#independent-expectations The rows state the folders without a trace, and the reasons of the lost events are literals.
 * @evidence contracts/testing.md#distinguishing-cases The same sink type opens a trace for an existing absolute folder. The budget keeps a reserve, so the event that did not fit is still named.
 * @evidence contracts/testing.md#execution-ownership TestABridgeTraceThatCannotWriteChangesNothing is a Go unit entry that writes in its own temporary folder and starts nothing.
 */
func TestABridgeTraceThatCannotWriteChangesNothing(t *testing.T) {
  directory := t.TempDir()
  for _, folder := range []string{"", "relative", filepath.Join(directory, "missing")} {
    t.Setenv("TTSC_E2E_TRACE", folder)
    if trace := (&evidenceTraceSink{}).open("prisma"); trace != nil {
      t.Errorf("%q opened a trace %q", folder, trace.invocation.ID())
    }
  }
  if trace := (*evidenceTraceSink)(nil).open("prisma"); trace != nil {
    t.Error("no sink opened a trace")
  }

  t.Setenv("TTSC_E2E_TRACE", directory)
  trace := (&evidenceTraceSink{}).open("prisma")
  if trace == nil {
    t.Fatal("an existing folder opened no trace")
  }
  trace.record("unencodable", 0, map[string]any{"value": func() {}})
  if metadata := trace.capture([]byte("long"), 3, false); metadata["capture"] != "too-large" || metadata["path"] != nil {
    t.Errorf("an output over the limit: %v", metadata)
  }

  events := readTrace(t, directory)
  if names := tracedNames(events); !slices.Equal(names, []string{"1 trace-integrity-failure", "1 trace-integrity-failure"}) {
    t.Fatalf("events %q", names)
  }
  if data := events[0].Data; data["failedEvent"] != "unencodable" || data["error"] != "json: unsupported type: func()" {
    t.Errorf("unencodable event is %v", data)
  }
  if data := events[1].Data; data["operation"] != "stdout-capture" || data["error"] != "Evidence trace payload budget exceeded" {
    t.Errorf("oversized capture event is %v", data)
  }

  exhaustedDir := t.TempDir()
  t.Setenv("TTSC_E2E_TRACE", exhaustedDir)
  exhausted := (&evidenceTraceSink{
    sink: e2etrace.Sink{Budget: evidenceTraceFailureReserve, FailureReserve: evidenceTraceFailureReserve},
  }).open("prisma")
  if exhausted == nil {
    t.Fatal("exhausted-budget sink opened no trace")
  }
  exhausted.record("beyond", 0, nil)
  exhaustedEvents := readTrace(t, exhaustedDir)
  if names := tracedNames(exhaustedEvents); !slices.Equal(names, []string{"1 trace-integrity-failure"}) {
    t.Fatalf("exhausted events %q", names)
  }
  if data := exhaustedEvents[0].Data; data["failedEvent"] != "beyond" || data["error"] != "writer output budget exceeded" {
    t.Errorf("budget exhaustion event is %v", data)
  }

  removedDir := filepath.Join(t.TempDir(), "gone")
  if err := os.Mkdir(removedDir, 0o700); err != nil {
    t.Fatal(err)
  }
  t.Setenv("TTSC_E2E_TRACE", removedDir)
  vanishing := (&evidenceTraceSink{}).open("prisma")
  if vanishing == nil {
    t.Fatal("existing folder opened no trace")
  }
  if err := os.RemoveAll(removedDir); err != nil {
    t.Fatal(err)
  }
  vanishing.record("removed", 0, nil)
  if _, err := os.Lstat(removedDir); !os.IsNotExist(err) {
    t.Errorf("the removed trace directory came back: %v", err)
  }
}
