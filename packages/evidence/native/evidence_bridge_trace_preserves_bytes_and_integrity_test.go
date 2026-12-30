package evidence

import (
  "bytes"
  "os"
  "path/filepath"
  "strconv"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
)

/**
 * Verifies the private observer preserves raw bytes and reports capture limits.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the actual private capture/record writer over an owned scratch stream. Exact whitespace-bearing JSON bytes survive without reconstruction. The overflow of a childprocess.Buffer keeps its original prefix/count/error and is captured as too-large; an occupied payload destination reports IO-failed. The authored near-budget boundary refuses even an empty payload and emits an integrity event.
 * @evidence contracts/testing.md#independent-expectations Literal bytes, a two-byte product buffer limit and an authored exhausted accounting state establish expectations independently of the trace output. The stream envelope must retain schema 1, actual writer PID, sink instance and core invocation `<instance>:1`; payload filenames retain ordinal 1. No parser DTO is used as actual bridge proof, and the near-budget state is not a measured 256MiB stress run.
 * @evidence contracts/testing.md#distinguishing-cases Complete capture contrasts with product overflow, payload IO refusal and depleted writer budget. Empty bytes still cost one file identity, so exhausted accounting cannot create unlimited empty files. Actual command execution, lookup pairing, opt-in initialization, native/Node digest agreement and lifecycle joins remain E consumer contributions.
 * @evidence contracts/testing.md#execution-ownership TestEvidenceBridgeTracePreservesBytesAndIntegrity is one selectable native Go entry with four synchronous named cases. Each directly owns an evidenceTraceSink fixture and t.TempDir, calls maintained file/buffer operations in-process and parses the actual resulting event stream. It starts no Node child, product host, installation or build and changes no process-global trace/cache state. Runtime and actual E connection remain separate verification.
 */
func TestEvidenceBridgeTracePreservesBytesAndIntegrity(t *testing.T) {
  for _, name := range []string{"exact-raw-bytes", "product-overflow", "payload-IO-failure", "exhausted-empty-capture"} {
    t.Run(name, func(t *testing.T) {
      root := t.TempDir()
      t.Setenv("TTSC_E2E_TRACE", root)
      sink := &evidenceTraceSink{}
      if name == "exhausted-empty-capture" {
        sink.sink.Budget = evidenceTraceFailureReserve
        sink.sink.FailureReserve = evidenceTraceFailureReserve
      }
      trace := sink.open("prisma")
      if trace == nil {
        t.Fatal("sink opened no trace")
      }
      instance := trace.invocation.ID()[:len(trace.invocation.ID())-len(":1")]
      raw := []byte(" { \"z\": 1, \"a\": [true] }\n")
      productLimit := 64 * 1024 * 1024
      exceeded := false
      expected := "complete"
      switch name {
      case "product-overflow":
        buffer := &childprocess.Buffer{Limit: 2, Refusal: errOutputLimit}
        count, err := buffer.Write([]byte("abcdef"))
        if count != 6 || err == nil || buffer.String() != "ab" || !buffer.Exceeded {
          t.Fatalf("product buffer must keep its original count/prefix/error: %d %v %q", count, err, buffer.String())
        }
        raw, productLimit, exceeded, expected = buffer.Bytes(), buffer.Limit, buffer.Exceeded, "too-large"
      case "payload-IO-failure":
        occupied := filepath.Join(root, strconv.Itoa(os.Getpid())+"-"+instance+"-1-stdout.bin")
        if err := os.Mkdir(occupied, 0o700); err != nil {
          t.Fatal(err)
        }
        expected = "IO-failed"
      case "exhausted-empty-capture":
        raw, expected = nil, "too-large"
      }
      metadata := trace.capture(raw, productLimit, exceeded)
      if metadata["capture"] != expected || metadata["observedByteLength"] != len(raw) {
        t.Fatalf("expected %s/%d, got %#v", expected, len(raw), metadata)
      }
      if name == "exact-raw-bytes" || name == "product-overflow" {
        relative, ok := metadata["path"].(string)
        if !ok {
          t.Fatalf("capture must name its actual payload: %#v", metadata)
        }
        observed, err := os.ReadFile(filepath.Join(root, relative))
        if err != nil || !bytes.Equal(observed, raw) {
          t.Fatalf("capture must preserve exact buffered bytes: %q, %v", observed, err)
        }
      }
      if name == "exact-raw-bytes" {
        trace.record("bridge-result", os.Getpid(), map[string]any{"stdout": metadata})
      }
      events := readTrace(t, root)
      if len(events) != 1 {
        t.Fatalf("one actual result or integrity event must be present: %+v", events)
      }
      expectedEvent := "trace-integrity-failure"
      if name == "exact-raw-bytes" {
        expectedEvent = "bridge-result"
      }
      event := events[0]
      if event.Event != expectedEvent || event.Instance != instance || event.Invocation != instance+":1" {
        t.Fatalf("the observed event must preserve its envelope and failure identity: %#v", event)
      }
      if sink.sink.BytesWritten() > sink.sink.Budget {
        t.Fatalf("accounting exceeded the complete writer budget: %d > %d", sink.sink.BytesWritten(), sink.sink.Budget)
      }
    })
  }
}
