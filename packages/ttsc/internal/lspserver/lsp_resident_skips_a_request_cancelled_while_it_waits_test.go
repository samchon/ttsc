package lspserver

import (
  "context"
  "errors"
  "testing"
  "testing/synctest"
)

// TestResidentSkipsARequestCancelledWhileItWaits verifies a request that the
// editor cancelled while another one held the plugin process is never sent.
//
// The process answers one request at a time, so cancelled code actions and
// formats used to run one after another before the next live request
// (samchon/ttsc#2300).
//
//  1. Hold the process on one request and start two that wait for it.
//  2. Cancel the first of them, and require its cancellation while the process
//     still works.
//  3. Let the process answer, and require that it receives the live request
//     alone, and stays eligible for resident answers.
//
// @evidence contracts/testing.md#behavioral-verification The real serveRun waits for the resident's turn; its result and the request lines the supplied process receives are read.
// @evidence contracts/testing.md#independent-expectations The request lines are literals of the serve protocol, and a cancelled request returns its own context's error.
// @evidence contracts/testing.md#distinguishing-cases The synctest bubble settles only after each request waits, which orders the cancellation after the wait began and before the turn is free. The live request behind the cancelled one shows that the turn is passed on.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; it starts no process.
func TestResidentSkipsARequestCancelledWhileItWaits(t *testing.T) {
  synctest.Test(t, func(t *testing.T) {
    plugin := NativeLSPPluginEntry{Name: "@ttsc/lint", Binary: "/cache/plugin"}
    hosts, source := newAuthoredResidents(t)
    release := make(chan struct{})
    hosts.answer = func(string) (string, bool) {
      <-release
      return `{"result":[],"code":0}` + "\n", false
    }
    type result struct {
      served bool
      err    error
    }
    ask := func(request context.Context, uri string) chan result {
      results := make(chan result, 1)
      go func() {
        _, served, err := source.serveRun(request, plugin, serveVerbCodeActions, []string{"--uri=" + uri})
        results <- result{served, err}
      }()
      synctest.Wait()
      return results
    }
    request, cancel := context.WithCancel(t.Context())
    held := ask(t.Context(), "file:///held.ts")
    cancelled := ask(request, "file:///cancelled.ts")
    live := ask(t.Context(), "file:///live.ts")
    cancel()
    if got := <-cancelled; !got.served || !errors.Is(got.err, context.Canceled) {
      t.Fatalf("a cancelled request returned served=%v err=%v", got.served, got.err)
    }
    close(release)
    for _, results := range []chan result{held, live} {
      if got := <-results; !got.served || got.err != nil {
        t.Fatalf("a live request returned served=%v err=%v", got.served, got.err)
      }
    }
    want := []string{
      `{"verb":"lsp-code-actions","uri":"file:///held.ts"}`,
      `{"verb":"lsp-code-actions","uri":"file:///live.ts"}`,
    }
    if len(hosts.requests) != len(want) || hosts.requests[0] != want[0] || hosts.requests[1] != want[1] {
      t.Fatalf("the process received %q, want %q", hosts.requests, want)
    }
    if len(source.serveUnsupported) != 0 {
      t.Fatal("a cancelled request made the plugin ineligible for resident answers")
    }
  })
}
