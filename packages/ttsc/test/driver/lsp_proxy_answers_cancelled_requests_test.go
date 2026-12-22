package driver_test

import (
  "encoding/json"
  "sync"
  "testing"
  "testing/synctest"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLSPProxyAnswersCancelledRequests verifies a cancelled request that the
// proxy answers itself gets one reply at once, and that the plugin's late answer
// is dropped.
//
// LSP requires a reply to every request, cancelled or not. The proxy used to
// forget such a request, so a client that waits for the reply kept its entry
// for the whole session (samchon/ttsc#2300).
//
//  1. Start each kind of request the proxy answers and block its plugin.
//  2. Cancel it, and require the reply while the plugin is still blocked.
//  3. Require the cancellation to reach upstream too.
//  4. Release the plugin and require no second reply.
//
// @evidence contracts/testing.md#behavioral-verification Proxy.Run reads the request and the cancellation from an editor pipe; the framed replies are compared.
// @evidence contracts/testing.md#independent-expectations Error -32800 is LSP's RequestCancelled, and the held code action reply is the literal upstream body.
// @evidence contracts/testing.md#distinguishing-cases A local code action, a command and a formatting have no other answer, while an augmented code action has upstream's. The blocked plugin separates an immediate reply from a late one.
// @evidence contracts/testing.md#execution-ownership Go test/driver runs the in-process proxy over io.Pipe with callbacks as the plugin; no process starts.
func TestLSPProxyAnswersCancelledRequests(t *testing.T) {
  const (
    codeAction = `{"jsonrpc":"2.0","id":7,"method":"textDocument/codeAction","params":{"textDocument":{"uri":"file:///a.ts"},"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":1}},"context":{"diagnostics":[]`
    upstream   = `{"jsonrpc":"2.0","id":7,"result":[{"title":"Add import","kind":"quickfix"}]}`
  )
  for _, c := range []struct {
    name, request, upstream string
  }{
    {"code action", codeAction + `,"only":["source.fixAll.ttsc"]}}}`, ""},
    {"augmented code action", codeAction + `}}}`, upstream},
    {"command", `{"jsonrpc":"2.0","id":7,"method":"workspace/executeCommand","params":{"command":"ttsc.lint.fixAll","arguments":["file:///a.ts"]}}`, ""},
    {"formatting", `{"jsonrpc":"2.0","id":7,"method":"textDocument/formatting","params":{"textDocument":{"uri":"file:///a.ts"}}}`, ""},
  } {
    verify := func(t *testing.T) {
      started, release := make(chan struct{}, 1), make(chan struct{})
      releasePlugin := sync.OnceFunc(func() { close(release) })
      block := func() {
        started <- struct{}{}
        <-release
      }
      h := newProxyHarness(t, &stubSource{
        commands: []string{"ttsc.lint.fixAll", "ttsc.format.document"},
        actionsFor: func(string, driver.LSPRange, driver.LSPCodeActionContext) []driver.LSPCodeAction {
          block()
          return []driver.LSPCodeAction{{Title: "ttsc fix", Kind: "source.fixAll.ttsc"}}
        },
        execute: func(string, []json.RawMessage) (*driver.LSPWorkspaceEdit, error) {
          block()
          return &driver.LSPWorkspaceEdit{Changes: map[string][]driver.LSPTextEdit{"file:///a.ts": {{NewText: "b"}}}}, nil
        },
      })
      t.Cleanup(releasePlugin)

      h.sendEditor([]byte(c.request))
      if c.upstream != "" {
        _ = h.recvUpstream()
        h.sendUpstream([]byte(c.upstream))
      }
      select {
      case <-started:
      case <-time.After(5 * time.Second):
        t.Fatal("the plugin was not asked")
      }
      h.sendEditor([]byte(`{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":7}}`))
      reply := h.recvEditor()
      if c.upstream != "" {
        if string(reply) != c.upstream {
          t.Fatalf("reply %s, want upstream's answer", reply)
        }
      } else {
        var answer struct {
          ID    int `json:"id"`
          Error struct {
            Code int `json:"code"`
          } `json:"error"`
        }
        if err := json.Unmarshal(reply, &answer); err != nil || answer.ID != 7 || answer.Error.Code != -32800 {
          t.Fatalf("reply %s, want error -32800 for request 7", reply)
        }
      }
      if method := h.recvUpstream(); !json.Valid(method) {
        t.Fatalf("upstream received %s", method)
      }
      releasePlugin()
      h.expectNoEditorFrame()
    }
    t.Run(c.name, func(t *testing.T) { synctest.Test(t, verify) })
  }
}
