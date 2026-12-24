package driver_test

import (
  "context"
  "encoding/json"
  "fmt"
  "io"
  "sync"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type lspInvocationHarness struct {
  cancel context.CancelFunc
  done   chan error
  input  *io.PipeWriter
  output *driver.FrameReader
  close  func()
}

// TestLSPServerIsolatesConcurrentUpstreams Verifies each server captures its
// own runner and validation policy.
//
// A package-global runner seam would let overlapping servers replace each
// other's runner between validation and execution. Two concurrent invocations
// must instead keep their dependency pair and lifecycle independent, including
// after one invocation closes.
//
// 1. Start two servers with distinct validators and tagged fake runners.
// 2. Exchange one request with each server and assert each runner answers it.
// 3. Close server A, then prove server B still uses runner B for another request.
//
// @evidence contracts/testing.md#behavioral-verification Two RunLSPServer calls retain their own cwd validators and tagged response runners, and B answers again after A closes.
// @evidence contracts/testing.md#independent-expectations Independent literal tags A/B and cwd values establish which invocation dependency pair handled each request.
// @evidence contracts/testing.md#distinguishing-cases Concurrent startup, per-server exchanges, A shutdown and surviving B exchange distinguish global-runner interference from isolated ownership.
// @evidence contracts/testing.md#execution-ownership Go test/driver uses two supported in-process upstream dependencies and pipe sessions, then awaits both server completions; no tsgo executable is used.
func TestLSPServerIsolatesConcurrentUpstreams(t *testing.T) {
  events := make(chan string, 4)
  cwdA := t.TempDir()
  cwdB := t.TempDir()

  start := func(tag, cwd string) *lspInvocationHarness {
    editorInR, editorInW := io.Pipe()
    editorOutR, editorOutW := io.Pipe()
    ctx, cancel := context.WithCancel(context.Background())
    done := make(chan error, 1)
    finished := make(chan struct{})

    validate := func(opts driver.LSPServerOptions) error {
      if opts.Cwd != cwd {
        return fmt.Errorf("validator %s received cwd %q, want %q", tag, opts.Cwd, cwd)
      }
      events <- "validate:" + tag
      return nil
    }
    runner := func(_ context.Context, in io.Reader, out io.Writer, opts driver.LSPServerOptions) error {
      if opts.Cwd != cwd {
        return fmt.Errorf("runner %s received cwd %q, want %q", tag, opts.Cwd, cwd)
      }
      events <- "run:" + tag
      reader := driver.NewFrameReader(in)
      for {
        _, body, err := reader.Read()
        if err != nil {
          return err
        }
        var request struct {
          ID json.RawMessage `json:"id"`
        }
        if err := json.Unmarshal(body, &request); err != nil {
          return err
        }
        response, err := json.Marshal(struct {
          JSONRPC string          `json:"jsonrpc"`
          ID      json.RawMessage `json:"id"`
          Result  string          `json:"result"`
        }{
          JSONRPC: "2.0",
          ID:      request.ID,
          Result:  tag,
        })
        if err != nil {
          return err
        }
        if err := driver.WriteFrame(out, response); err != nil {
          return err
        }
      }
    }

    go func() {
      defer close(finished)
      done <- driver.RunLSPServer(ctx, driver.LSPServerOptions{
        In:  editorInR,
        Out: editorOutW,
        Err: io.Discard,
        Cwd: cwd,
        Upstream: driver.LSPUpstream{
          Runner:    runner,
          Validator: validate,
        },
      })
    }()

    var closeOnce sync.Once
    closeSession := func() {
      closeOnce.Do(func() {
        cancel()
        _ = editorInW.Close()
        _ = editorOutR.Close()
        _ = editorInR.Close()
        _ = editorOutW.Close()
      })
    }
    t.Cleanup(func() {
      closeSession()
      <-finished
    })

    return &lspInvocationHarness{
      cancel: cancel,
      done:   done,
      input:  editorInW,
      output: driver.NewFrameReader(editorOutR),
      close:  closeSession,
    }
  }

  serverA := start("A", cwdA)
  serverB := start("B", cwdB)

  observed := map[string]bool{}
  for len(observed) != 4 {
    observed[<-events] = true
  }
  for _, expected := range []string{"validate:A", "run:A", "validate:B", "run:B"} {
    if !observed[expected] {
      t.Fatalf("missing invocation event %q; observed=%v", expected, observed)
    }
  }

  exchange := func(server *lspInvocationHarness, id int, expected string) {
    request, err := json.Marshal(struct {
      JSONRPC string `json:"jsonrpc"`
      ID      int    `json:"id"`
      Method  string `json:"method"`
    }{JSONRPC: "2.0", ID: id, Method: "test/ping"})
    if err != nil {
      t.Fatal(err)
    }
    if err := driver.WriteFrame(server.input, request); err != nil {
      t.Fatal(err)
    }

    _, body, err := server.output.Read()
    if err != nil {
      t.Fatal(err)
    }
    var envelope struct {
      ID     int    `json:"id"`
      Result string `json:"result"`
    }
    if err := json.Unmarshal(body, &envelope); err != nil {
      t.Fatal(err)
    }
    if envelope.ID != id || envelope.Result != expected {
      t.Fatalf("response mismatch: id=%d result=%q, want id=%d result=%q", envelope.ID, envelope.Result, id, expected)
    }
  }

  exchange(serverA, 1, "A")
  exchange(serverB, 2, "B")

  serverA.close()
  if err := <-serverA.done; err != nil {
    t.Fatalf("server A did not close cleanly: %v", err)
  }

  exchange(serverB, 3, "B")
  serverB.close()
  if err := <-serverB.done; err != nil {
    t.Fatalf("server B did not close cleanly: %v", err)
  }
}
