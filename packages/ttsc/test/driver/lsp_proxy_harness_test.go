package driver_test

import (
  "context"
  "errors"
  "fmt"
  "io"
  "net/url"
  "os"
  "path/filepath"
  "sync"
  "testing"
  "testing/synctest"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

const (
  proxyHarnessFrameTimeout    = 10 * time.Second
  proxyHarnessShutdownTimeout = 3 * time.Second
)

// proxyHarness wires the byte-level LSP proxy onto in-memory pipes so
// tests can drive editor traffic, simulate the upstream tsgo server's
// outgoing traffic, and observe what the proxy chose to forward versus
// rewrite. Every test owns its own harness via t.Cleanup so closes are
// deterministic even when an assertion fails mid-frame.
type proxyHarness struct {
  t      *testing.T
  proxy  *driver.Proxy
  cancel context.CancelFunc

  editorInW    *io.PipeWriter
  editorOutR   *io.PipeReader
  upstreamInR  *io.PipeReader
  upstreamOutW *io.PipeWriter

  editorOutFR  *driver.FrameReader
  upstreamInFR *driver.FrameReader

  runErrMu sync.Mutex
  runErr   error
  runDone  chan struct{}
}

// newProxyHarness constructs the harness with the supplied PluginSource.
// Passing a nil source makes the proxy fall back to NullPluginSource{}.
func newProxyHarness(t *testing.T, source driver.PluginSource) *proxyHarness {
  t.Helper()
  return newProxyHarnessWithOptions(t, source, driver.ProxyOptions{})
}

func newProxyHarnessWithOptions(t *testing.T, source driver.PluginSource, opts driver.ProxyOptions) *proxyHarness {
  t.Helper()
  return newProxyHarnessWithEditorOut(t, source, opts, func(w io.Writer) io.Writer { return w })
}

// newProxyHarnessWithEditorOut constructs the harness with the proxy's editor
// output passed through wrap, so a test can stand between the proxy and the
// editor side of the pipe, such as holding a write the proxy is making.
func newProxyHarnessWithEditorOut(
  t *testing.T,
  source driver.PluginSource,
  opts driver.ProxyOptions,
  wrap func(io.Writer) io.Writer,
) *proxyHarness {
  t.Helper()
  edInR, edInW := io.Pipe()
  edOutR, edOutW := io.Pipe()
  upInR, upInW := io.Pipe()
  upOutR, upOutW := io.Pipe()

  ctx, cancel := context.WithCancel(context.Background())
  opts.EditorIn = edInR
  opts.EditorOut = wrap(edOutW)
  opts.UpstreamIn = upInW
  opts.UpstreamOut = upOutR
  opts.Source = source
  proxy := driver.NewProxy(opts)

  h := &proxyHarness{
    t:            t,
    proxy:        proxy,
    cancel:       cancel,
    editorInW:    edInW,
    editorOutR:   edOutR,
    upstreamInR:  upInR,
    upstreamOutW: upOutW,
    editorOutFR:  driver.NewFrameReader(edOutR),
    upstreamInFR: driver.NewFrameReader(upInR),
    runDone:      make(chan struct{}),
  }
  go func() {
    err := proxy.Run(ctx)
    h.runErrMu.Lock()
    h.runErr = err
    h.runErrMu.Unlock()
    close(h.runDone)
    edInR.Close()
    edOutW.Close()
    upInW.Close()
    upOutR.Close()
  }()
  t.Cleanup(func() {
    if err := h.shutdown(); err != nil && !t.Failed() {
      t.Errorf("proxy.Run shutdown: %v", err)
    }
  })
  return h
}

// shutdown closes the proxy by draining both inbound streams. Tests
// should call this directly only when they need to assert on the
// returned error; otherwise t.Cleanup runs it.
func (h *proxyHarness) shutdown() error {
  _ = h.editorInW.Close()
  _ = h.upstreamOutW.Close()
  // A failed assertion can leave the proxy blocked writing to an output pipe
  // that the test stopped reading. Only force-close readers on that already
  // failed path; a healthy test must prove that proxy.Run drains normally.
  if h.t.Failed() {
    _ = h.editorOutR.Close()
    _ = h.upstreamInR.Close()
  }
  forced := false
  select {
  case <-h.runDone:
  case <-time.After(proxyHarnessShutdownTimeout):
    forced = true
    _ = h.editorOutR.Close()
    _ = h.upstreamInR.Close()
    h.cancel()
    select {
    case <-h.runDone:
    case <-time.After(time.Second):
      h.t.Fatal("proxy.Run did not return after cancel")
    }
  }
  h.cancel()
  _ = h.editorOutR.Close()
  _ = h.upstreamInR.Close()
  h.runErrMu.Lock()
  defer h.runErrMu.Unlock()
  if forced {
    if h.runErr != nil {
      return fmt.Errorf(
        "proxy.Run did not drain within %s: %w",
        proxyHarnessShutdownTimeout,
        h.runErr,
      )
    }
    return fmt.Errorf(
      "proxy.Run did not drain within %s",
      proxyHarnessShutdownTimeout,
    )
  }
  return h.runErr
}

// sendEditor writes a frame to the editor->proxy stream.
func (h *proxyHarness) sendEditor(body []byte) {
  h.t.Helper()
  if err := driver.WriteFrame(h.editorInW, body); err != nil {
    h.t.Fatalf("sendEditor write: %v", err)
  }
}

// sendUpstream writes a frame as if it came from the upstream tsgo
// server toward the editor.
func (h *proxyHarness) sendUpstream(body []byte) {
  h.t.Helper()
  if err := driver.WriteFrame(h.upstreamOutW, body); err != nil {
    h.t.Fatalf("sendUpstream write: %v", err)
  }
}

// recvUpstream returns the next frame the proxy forwarded to the
// upstream tsgo server (i.e. an editor->server message after the proxy's
// intercepts). Uses a bounded wait so a missing frame fails deterministically.
func (h *proxyHarness) recvUpstream() []byte {
  h.t.Helper()
  return h.readWithTimeout(h.upstreamInFR, "upstream")
}

// recvEditor returns the next frame the proxy sent back to the editor.
func (h *proxyHarness) recvEditor() []byte {
  h.t.Helper()
  return h.readWithTimeout(h.editorOutFR, "editor")
}

func (h *proxyHarness) readWithTimeout(fr *driver.FrameReader, label string) []byte {
  h.t.Helper()
  type readResult struct {
    body []byte
    err  error
  }
  result := make(chan readResult, 1)
  go func() {
    _, body, err := fr.Read()
    result <- readResult{body, err}
  }()
  select {
  case r := <-result:
    if r.err != nil && !errors.Is(r.err, driver.ErrFrameClosed) {
      h.t.Fatalf("%s frame read: %v", label, r.err)
    }
    return r.body
  case <-time.After(proxyHarnessFrameTimeout):
    h.t.Fatalf(
      "%s frame did not arrive in %s",
      label,
      proxyHarnessFrameTimeout,
    )
    return nil
  }
}

// expectNoUpstreamFrame asserts that nothing the editor sent so far reached the
// upstream tsgo server. The proxy decides over editor messages one by one, so
// a later message that arrives first proves the earlier ones were kept. A reply
// the proxy writes before it reads on, such as a refusal for a dirty document,
// must have been received already.
func (h *proxyHarness) expectNoUpstreamFrame() {
  h.t.Helper()
  const marker = `{"jsonrpc":"2.0","method":"$/marker"}`
  arrived := make(chan []byte, 1)
  go func() {
    _, body, _ := h.upstreamInFR.Read()
    arrived <- body
  }()
  go func() { _ = driver.WriteFrame(h.editorInW, []byte(marker)) }()
  select {
  case body := <-arrived:
    if string(body) != marker {
      h.t.Fatalf("upstream received a frame it should not have:\n%s", body)
    }
  case <-time.After(proxyHarnessFrameTimeout):
    h.t.Fatal("the proxy stopped forwarding the editor's messages")
  }
}

// expectNoEditorFrame asserts that the proxy sends the editor nothing more once
// all it started has settled and its timers have run out. The clock is that of
// the test's synctest bubble, so the window costs no time and cannot be too
// short for a slow host.
func (h *proxyHarness) expectNoEditorFrame() {
  h.t.Helper()
  arrived := make(chan []byte, 1)
  go func() {
    if _, body, err := h.editorOutFR.Read(); err == nil {
      arrived <- body
    }
  }()
  time.Sleep(time.Second)
  synctest.Wait()
  select {
  case body := <-arrived:
    h.t.Fatalf("editor received a frame it should not have:\n%s", body)
  default:
  }
}

func writeLSPDiskFile(t *testing.T, text string) string {
  t.Helper()
  file := filepath.Join(t.TempDir(), "source.ts")
  if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
    t.Fatal(err)
  }
  return fileURIForPath(file)
}

// fileURIForPath encodes an OS path as a file:// uri the same way editors do,
// prefixing a leading slash for volume-qualified Windows paths.
func fileURIForPath(path string) string {
  uriPath := filepath.ToSlash(path)
  if filepath.VolumeName(path) != "" && uriPath[0] != '/' {
    uriPath = "/" + uriPath
  }
  return (&url.URL{Scheme: "file", Path: uriPath}).String()
}
