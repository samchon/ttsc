package rule

import (
  "strings"
  "testing"
  "unsafe"
)

// TestProjectInputTraceOwnsEachQuestionOnce verifies that repeated reads
// compare fresh answers without copying the path each time (#3212).
//
//  1. Record two operations using a small slice of a large string.
//  2. Measure repeated reads and count the questions reaching the reader.
//  3. Change one answer and require replay to reject the conflict.
//
// @evidence contracts/testing.md#behavioral-verification Both operations run through the trace and the supplied reader, including the final conflicting read.
// @evidence contracts/testing.md#independent-expectations Two operations need two owned records. Repeating them adds no records or allocations, but every request still reaches the reader.
// @evidence contracts/testing.md#distinguishing-cases Borrowing the first name retains the large buffer. Cloning duplicates allocates in the measured loop. Memoizing answers loses the conflict.
// @evidence contracts/testing.md#execution-ownership The sequential measurement uses authored strings and counters. It compares addresses without writing through them.
func TestProjectInputTraceOwnsEachQuestionOnce(t *testing.T) {
  reader := &authoredInputs{link: "target", physical: "resolved"}
  trace := NewProjectInputTrace(reader)
  buffer := strings.Repeat("x", 1<<20) + "source.ts"
  name := buffer[1<<20:]
  read := func() {
    trace.Readlink(name)
    trace.EvalSymlinks(name)
  }
  read()
  if len(trace.order) != 2 || len(trace.reads) != 2 {
    t.Fatal("expected one record per operation")
  }
  for _, key := range trace.order {
    if key.name != name || unsafe.StringData(key.name) == unsafe.StringData(name) {
      t.Fatal("the trace must own its first spelling")
    }
  }
  calls := 0
  allocated := testing.AllocsPerRun(10, func() {
    for range 128 {
      read()
      calls++
    }
  })
  if allocated != 0 {
    t.Errorf("duplicate trace allocations = %.0f, want 0", allocated)
  }
  if reader.reads != 2+2*calls || len(trace.order) != 2 || len(trace.reads) != 2 {
    t.Fatalf("reads=%d pairs=%d records=%d", reader.reads, calls, len(trace.order))
  }
  reader.link = "other"
  trace.Readlink(name)
  reader.link = "target"
  if trace.Stands(reader) {
    t.Fatal("a repeated question concealed a conflicting answer")
  }
}
