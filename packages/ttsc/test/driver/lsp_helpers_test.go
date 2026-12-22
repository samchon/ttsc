package driver_test

import (
  "bytes"
  "context"
  "encoding/json"
  "fmt"
  "io"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// buildFrame produces a Content-Length-framed LSP wire message from the
// JSON body. Tests pass either pre-marshaled JSON or any struct/map; in
// the latter case the helper marshals it. This keeps individual test
// files focused on the assertion instead of repeating header math.
func buildFrame(t *testing.T, body any) []byte {
  t.Helper()
  var raw []byte
  switch v := body.(type) {
  case []byte:
    raw = v
  case string:
    raw = []byte(v)
  default:
    encoded, err := json.Marshal(body)
    if err != nil {
      t.Fatal(err)
    }
    raw = encoded
  }
  return append([]byte(fmt.Sprintf("Content-Length: %d\r\n\r\n", len(raw))), raw...)
}

// chainFrames concatenates many wire frames into a single byte stream
// for FrameReader tests that exercise multi-frame consumption.
func chainFrames(frames ...[]byte) []byte {
  var out bytes.Buffer
  for _, frame := range frames {
    out.Write(frame)
  }
  return out.Bytes()
}

// flakyWriter fails the configured byte boundary so write-error paths
// can be exercised without depending on filesystem or network state.
type flakyWriter struct {
  failAfter int
  written   int
  err       error
}

// newFlakyWriter returns a writer that succeeds for the first failAfter
// bytes and then returns the supplied error on every subsequent Write.
func newFlakyWriter(failAfter int, err error) *flakyWriter {
  return &flakyWriter{failAfter: failAfter, err: err}
}

func (w *flakyWriter) Write(p []byte) (int, error) {
  if w.written >= w.failAfter {
    return 0, w.err
  }
  remaining := w.failAfter - w.written
  if len(p) <= remaining {
    w.written += len(p)
    return len(p), nil
  }
  w.written += remaining
  return remaining, w.err
}

// uncloseableReader hides every method but Read, as a stdin whose blocked read
// closing cannot interrupt offers nothing that would unblock it.
type uncloseableReader struct{ io.Reader }

// tsgoLikeUpstream answers `shutdown` with a null result and quits on `exit`,
// as `tsgo --lsp --stdio` does, then returns once its input ends, as the real
// runner's exec.Cmd.Wait returns only after the copy into the process's stdin
// has drained.
func tsgoLikeUpstream(_ context.Context, in io.Reader, out io.Writer, _ driver.LSPServerOptions) error {
  fr := driver.NewFrameReader(in)
  for {
    _, body, err := fr.Read()
    if err != nil {
      return err
    }
    env, parseErr := driver.ParseEnvelope(body)
    if parseErr != nil {
      continue
    }
    switch env.Method {
    case "shutdown":
      if err := driver.WriteFrame(out, []byte(`{"jsonrpc":"2.0","id":`+string(env.ID)+`,"result":null}`)); err != nil {
        return err
      }
    case "exit":
      _, _ = io.Copy(io.Discard, in)
      return nil
    }
  }
}
