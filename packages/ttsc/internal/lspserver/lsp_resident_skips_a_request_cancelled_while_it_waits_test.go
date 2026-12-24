package lspserver

import (
  "context"
  "errors"
  "path/filepath"
  "testing"
)

// TestResidentSkipsARequestCancelledWhileItWaits verifies a request that the
// editor cancelled while another one held the plugin process is never sent.
//
// The process answers one request at a time, so cancelled code actions and
// formats used to run one after another before the next live request
// (samchon/ttsc#2300).
//
//  1. Hold the process's turn and start a request that waits for it.
//  2. Cancel the request, then give the turn up.
//  3. Require the cancellation as its result, no process started and the plugin
//     still eligible for resident answers.
//
// @evidence contracts/testing.md#behavioral-verification The real serveRun waits on the resident's own lock; its result, the resident's process and the eligibility record are read.
// @evidence contracts/testing.md#independent-expectations The binary does not exist, so a request that is sent fails to start it and records the plugin as unsupported.
// @evidence contracts/testing.md#distinguishing-cases The overlay provider runs just before the wait, which orders the cancellation after the request started and before its turn.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; it starts no process.
func TestResidentSkipsARequestCancelledWhileItWaits(t *testing.T) {
  plugin := NativeLSPPluginEntry{Binary: filepath.Join(t.TempDir(), "missing")}
  source := &NativePluginSource{cwd: t.TempDir()}
  key := pluginKey(plugin, source.projectContextJSON)
  resident := &residentSidecar{}
  source.residents = map[string]*residentSidecar{key: resident}
  waiting := make(chan struct{})
  source.SetDocumentOverlayProvider(func() []DocumentOverlay {
    close(waiting)
    return nil
  })
  request, cancel := context.WithCancel(t.Context())
  type result struct {
    served bool
    err    error
  }
  results := make(chan result, 1)
  resident.mu.Lock()
  go func() {
    _, served, err := source.serveRun(request, plugin, serveVerbCodeActions, []string{"--uri=file:///a.ts"})
    results <- result{served, err}
  }()
  <-waiting
  cancel()
  resident.mu.Unlock()
  if got := <-results; !got.served || !errors.Is(got.err, context.Canceled) {
    t.Fatalf("a cancelled request returned served=%v err=%v", got.served, got.err)
  }
  if resident.process != nil || source.serveUnsupported[key] {
    t.Fatal("a cancelled request reached the plugin process")
  }
}
