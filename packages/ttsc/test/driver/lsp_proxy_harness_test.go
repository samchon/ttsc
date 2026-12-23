package driver_test

import (
  "context"
  "errors"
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
  edInR, edInW := io.Pipe()
  edOutR, edOutW := io.Pipe()
  upInR, upInW := io.Pipe()
  upOutR, upOutW := io.Pipe()

  ctx, cancel := context.WithCancel(context.Background())
  opts.EditorIn = edInR
  opts.EditorOut = edOutW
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
    h.cancel()
  }
  <-h.runDone
  h.cancel()
  _ = h.editorOutR.Close()
  _ = h.upstreamInR.Close()
  h.runErrMu.Lock()
  defer h.runErrMu.Unlock()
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
// intercepts). A frame that never comes is a deadlock, which a synctest bubble
// reports at once and go test at its own limit, both with every goroutine.
func (h *proxyHarness) recvUpstream() []byte {
  h.t.Helper()
  return h.read(h.upstreamInFR, "upstream")
}

// recvEditor returns the next frame the proxy sent back to the editor.
func (h *proxyHarness) recvEditor() []byte {
  h.t.Helper()
  return h.read(h.editorOutFR, "editor")
}

func (h *proxyHarness) read(fr *driver.FrameReader, label string) []byte {
  h.t.Helper()
  _, body, err := fr.Read()
  if err != nil && !errors.Is(err, driver.ErrFrameClosed) {
    h.t.Fatalf("%s frame read: %v", label, err)
  }
  return body
}

// expectNoUpstreamFrame asserts that nothing the editor sent so far reached the
// upstream tsgo server. The proxy decides over editor messages one by one, so
// a later message that arrives first proves the earlier ones were kept. A reply
// the proxy writes before it reads on, such as a refusal for a dirty document,
// must have been received already.
func (h *proxyHarness) expectNoUpstreamFrame() {
  h.t.Helper()
  const marker = `{"jsonrpc":"2.0","method":"$/marker"}`
  go func() { _ = driver.WriteFrame(h.editorInW, []byte(marker)) }()
  if body := h.recvUpstream(); string(body) != marker {
    h.t.Fatalf("upstream received a frame it should not have:\n%s", body)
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
