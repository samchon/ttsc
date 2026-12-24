package driver_test

import (
  "context"
  "io"
  "os"
  "testing"
  "testing/synctest"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// closingEditorInput is an editor input whose Close ends a pending read with
// os.ErrClosed, as closing an *os.File stdin does to a read it interrupts or
// one that starts after it.
type closingEditorInput struct {
  r *io.PipeReader
  w *io.PipeWriter
}

func (in closingEditorInput) Read(p []byte) (int, error) { return in.r.Read(p) }

func (in closingEditorInput) Close() error {
  return in.w.CloseWithError(os.ErrClosed)
}

// TestLSPServerEndsCleanlyWhenItsTeardownClosesTheEditorInput Verifies that a
// session ends without an error when the editor input ends with os.ErrClosed,
// whichever side of the teardown ends first.
//
// The upstream runner is held, so each order is forced rather than hoped for.
//
//  1. Send shutdown and exit, let the runner end first, and let the teardown
//     close the editor input.
//  2. Do it again with the editor input ending while the runner is held.
//  3. End the editor input of a proxy alone, before its upstream ends.
//  4. Require nil every time.
//
// @evidence contracts/testing.md#behavioral-verification RunLSPServer and Proxy.Run return nil after the editor input ends with os.ErrClosed.
// @evidence contracts/testing.md#independent-expectations The custom reader reproduces closed-file input failure, which clean teardown must fold.
// @evidence contracts/testing.md#distinguishing-cases The runner ends before the editor input and after it. The proxy alone shows its own fold, which the server's would hide.
// @evidence contracts/testing.md#execution-ownership An injected runner around tsgoLikeUpstream runs in Go over pipes in a synctest bubble; no native LSP server starts. Go discovers TestLSPServerEndsCleanlyWhenItsTeardownClosesTheEditorInput under ./test/driver.
func TestLSPServerEndsCleanlyWhenItsTeardownClosesTheEditorInput(t *testing.T) {
  for _, order := range []struct {
    name        string
    editorFirst bool
  }{
    {"runner first", false},
    {"editor input first", true},
  } {
    verify := func(t *testing.T) { verifyTeardownOrder(t, order.editorFirst) }
    t.Run(order.name, func(t *testing.T) { synctest.Test(t, verify) })
  }
  t.Run("proxy alone", func(t *testing.T) {
    synctest.Test(t, func(t *testing.T) {
      // The harness requires nil of Proxy.Run when the test ends.
      h := newProxyHarness(t, nil)
      _ = h.editorInW.CloseWithError(os.ErrClosed)
      synctest.Wait()
    })
  })
}

func verifyTeardownOrder(t *testing.T, editorFirst bool) {
  cwd := t.TempDir()
  editorInR, editorInW := io.Pipe()
  editorOutR, editorOutW := io.Pipe()
  defer editorOutW.Close()
  go func() { _, _ = io.Copy(io.Discard, editorOutR) }()

  release := make(chan struct{})
  runner := func(ctx context.Context, in io.Reader, out io.Writer, opts driver.LSPServerOptions) error {
    err := tsgoLikeUpstream(ctx, in, out, opts)
    <-release
    return err
  }
  done := make(chan error, 1)
  go func() {
    done <- driver.RunLSPServer(context.Background(), driver.LSPServerOptions{
      In:       closingEditorInput{r: editorInR, w: editorInW},
      Out:      editorOutW,
      Err:      io.Discard,
      Cwd:      cwd,
      Upstream: driver.LSPUpstream{Runner: runner},
    })
  }()
  for _, frame := range []string{
    `{"jsonrpc":"2.0","id":1,"method":"shutdown"}`,
    `{"jsonrpc":"2.0","method":"exit"}`,
  } {
    if err := driver.WriteFrame(editorInW, []byte(frame)); err != nil {
      t.Fatal(err)
    }
  }
  if editorFirst {
    _ = editorInW.CloseWithError(os.ErrClosed)
  }
  synctest.Wait()
  close(release)
  synctest.Wait()
  select {
  case err := <-done:
    if err != nil {
      t.Fatalf("exit after shutdown must end cleanly, got %v", err)
    }
  default:
    // End the session, or the bubble cannot.
    _ = editorInW.Close()
    t.Fatal("RunLSPServer kept running after exit")
  }
}
