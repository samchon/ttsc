package evidence

import (
  "os"
  "path/filepath"
  "slices"
  "testing"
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
 * 2. Record a value that JSON cannot hold and an event beyond the budget.
 * 3. Capture an output that is longer than the limit of its product.
 * 4. Remove the stream and record again.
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
      t.Errorf("%q opened a trace at %q", folder, trace.writer.path)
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
  trace.writer.bytes = evidenceTraceLimit - evidenceTraceFailureReserve
  trace.record("beyond", 0, nil)

  events := readTrace(t, directory)
  if names := tracedNames(events); !slices.Equal(names, []string{"1 trace-integrity-failure", "1 trace-integrity-failure", "1 trace-integrity-failure"}) {
    t.Fatalf("events %q", names)
  }
  for index, want := range [][2]string{
    {"unencodable", "json: unsupported type: func()"},
    {"stdout-capture", "Evidence trace payload budget exceeded"},
    {"beyond", "Evidence trace writer byte budget exceeded"},
  } {
    if data := events[index].Data; data["operation"] != want[0] || data["error"] != want[1] {
      t.Errorf("event %d is %v, want %q", index, data, want)
    }
  }

  if err := os.Remove(trace.writer.path); err != nil {
    t.Fatal(err)
  }
  trace.record("removed", 0, nil)
  if _, err := os.Lstat(trace.writer.path); !os.IsNotExist(err) {
    t.Errorf("the removed stream came back: %v", err)
  }
}
