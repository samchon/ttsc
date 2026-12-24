package driver_test

import (
  "bytes"
  "context"
  "errors"
  "fmt"
  "io"
  "os"
  "strings"
  "testing"
  "testing/synctest"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// failingEditorOut is an editor output whose every write fails with err.
type failingEditorOut struct{ err error }

func (w failingEditorOut) Write([]byte) (int, error) { return 0, w.err }

// TestLSPServerReturnsTheErrorOfTheSession verifies which end of a session
// RunLSPServer reports as a failure and which as a clean end.
//
// The launcher turns this result into the server's exit status. An editor
// restarts a server that failed, so an ordinary quit must not look like a crash,
// and a crash must not look like a quit.
//
//  1. End the upstream runner with each error a teardown causes, with a crash
//     and with a panic, while the editor keeps its input open.
//  2. Let the editor's output fail alone and beside a crashed runner.
//  3. Send `exit` with and without `shutdown` on an input that never ends and
//     cannot be closed, before runners that succeed and that fail.
//  4. Require every session to end by itself with the listed error.
//
// @evidence contracts/testing.md#behavioral-verification RunLSPServer serves each session over pipes; its returned error and the frame the editor received are compared.
// @evidence contracts/testing.md#independent-expectations LSP ends a session with failure when `exit` came without `shutdown`; the crash and the write failure are separately allocated errors.
// @evidence contracts/testing.md#distinguishing-cases One runner error is a crash before `exit` and nothing after it; two failures at once show which one is reported.
// @evidence contracts/testing.md#execution-ownership Go unit in test/driver with injected runners in a synctest bubble; no process starts.
func TestLSPServerReturnsTheErrorOfTheSession(t *testing.T) {
  crash := errors.New("the upstream crashed")
  unwritable := errors.New("the editor's output failed")
  const (
    shutdown = `{"jsonrpc":"2.0","id":1,"method":"shutdown"}`
    exit     = `{"jsonrpc":"2.0","method":"exit"}`
  )
  // returns ends at once, notifies writes one frame first, and serves waits for
  // the editor's exit.
  returns := func(err error) driver.LSPUpstreamRunner {
    return func(context.Context, io.Reader, io.Writer, driver.LSPServerOptions) error { return err }
  }
  notifies := func(err error) driver.LSPUpstreamRunner {
    return func(_ context.Context, in io.Reader, out io.Writer, _ driver.LSPServerOptions) error {
      if failed := driver.WriteFrame(out, []byte(`{"jsonrpc":"2.0","method":"window/logMessage","params":{}}`)); failed != nil {
        return failed
      }
      if err == nil {
        _, _ = io.Copy(io.Discard, in)
      }
      return err
    }
  }
  serves := func(err error) driver.LSPUpstreamRunner {
    return func(ctx context.Context, in io.Reader, out io.Writer, opts driver.LSPServerOptions) error {
      if failed := tsgoLikeUpstream(ctx, in, out, opts); failed != nil {
        t.Errorf("the exit notification never reached the runner: %v", failed)
      }
      return err
    }
  }

  for _, row := range []struct {
    name   string
    runner driver.LSPUpstreamRunner
    frames []string
    out    io.Writer
    want   error
  }{
    {"closed pipe", returns(fmt.Errorf("write: %w", io.ErrClosedPipe)), nil, nil, nil},
    {"cancelled", returns(context.Canceled), nil, nil, nil},
    {"end of the frames", returns(driver.ErrFrameClosed), nil, nil, nil},
    {"closed file", returns(fmt.Errorf("read: %w", os.ErrClosed)), nil, nil, nil},
    {"crash", returns(crash), nil, nil, crash},
    {"panic", func(context.Context, io.Reader, io.Writer, driver.LSPServerOptions) error { panic("synthetic panic") }, nil, nil, driver.ErrLSPUpstreamPanic},
    {"failed output", notifies(nil), nil, failingEditorOut{unwritable}, unwritable},
    {"crash and failed output", notifies(crash), nil, failingEditorOut{unwritable}, crash},
    {"exit after shutdown", serves(nil), []string{shutdown, exit}, nil, nil},
    {"crash after shutdown and exit", serves(crash), []string{shutdown, exit}, nil, nil},
    {"exit without shutdown", serves(nil), []string{exit}, nil, driver.ErrLSPExitWithoutShutdown},
    {"crash after exit without shutdown", serves(crash), []string{exit}, nil, driver.ErrLSPExitWithoutShutdown},
  } {
    t.Run(row.name, func(t *testing.T) {
      cwd := t.TempDir()
      synctest.Test(t, func(t *testing.T) {
        editorInR, editorInW := io.Pipe()
        defer editorInW.Close()
        var input io.Reader = editorInR
        if len(row.frames) != 0 {
          input = uncloseableReader{editorInR}
        }
        received := &bytes.Buffer{}
        var output io.Writer = received
        if row.out != nil {
          output = row.out
        }
        done := make(chan error, 1)
        go func() {
          done <- driver.RunLSPServer(t.Context(), driver.LSPServerOptions{
            In: input, Out: output, Err: io.Discard, Cwd: cwd,
            Upstream: driver.LSPUpstream{Runner: row.runner},
          })
        }()
        for _, frame := range row.frames {
          if err := driver.WriteFrame(editorInW, []byte(frame)); err != nil {
            t.Fatal(err)
          }
        }
        synctest.Wait()
        var err error
        select {
        case err = <-done:
        default:
          t.Fatal("the session kept running")
        }
        if row.want == nil && err != nil || !errors.Is(err, row.want) {
          t.Fatalf("the session returned %v, want %v", err, row.want)
        }
        if row.want == driver.ErrLSPUpstreamPanic && !strings.Contains(err.Error(), "synthetic panic") {
          t.Fatalf("the panic's value is lost: %v", err)
        }
        if len(row.frames) == 2 && !strings.Contains(received.String(), `{"jsonrpc":"2.0","id":1,"result":null}`) {
          t.Fatalf("the editor received %q, want the shutdown response", received)
        }
      })
    })
  }
}
