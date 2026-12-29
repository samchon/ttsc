package lspserver

import (
  "bytes"
  "testing"
)

// TestLSPRequestsWithAnUnusableIDLeaveNothingBehind verifies messages whose id is
// neither a number nor a string.
//
// JSON-RPC allows no other id, so nothing can correlate a later response or
// cancellation with such a message. A record kept for it would stay for the
// whole session.
//
//  1. Send an initialize request, a code action and a completion under such an
//     id. Require that each goes to upstream and leaves no record.
//  2. Send a formatting request, which only the proxy can answer. Require one
//     reply that repeats the id.
//  3. Pass a response under the id from each side, and require it unchanged.
//
// @evidence contracts/testing.md#behavioral-verification The tables of waiting requests stay empty, the one local reply carries the id of its request, and both responses pass.
// @evidence contracts/testing.md#independent-expectations The expected reply is written out by hand, and the responses are compared with their own bytes.
// @evidence contracts/testing.md#distinguishing-cases A boolean, an array and a null each stand for the shapes that the protocol forbids. The formatting request differs from the others in that the proxy owns its answer.
// @evidence contracts/testing.md#execution-ownership The unit calls the real envelope handlers with a source that answers at once. No upstream server or editor is connected.
func TestLSPRequestsWithAnUnusableIDLeaveNothingBehind(t *testing.T) {
  for _, id := range []string{`true`, `[7]`, `null`} {
    output := &bytes.Buffer{}
    proxy := NewProxy(ProxyOptions{EditorOut: output, Source: &stateSource{}})
    for method, params := range map[string]string{
      methodInitialize: `{"capabilities":{}}`,
      methodCodeAction: `{"textDocument":{"uri":"` + stateDocument + `"},"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"context":{"diagnostics":[]}}`,
      methodCompletion: `{"textDocument":{"uri":"` + stateDocument + `"},"position":{"line":0,"character":0}}`,
    } {
      body := `{"jsonrpc":"2.0","id":` + id + `,"method":"` + method + `","params":` + params + `}`
      if handled, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); handled || err != nil {
        t.Errorf("%s with the id %s: handled=%v err=%v, want it forwarded", method, id, handled, err)
      }
    }
    if len(proxy.pendingInitialize)+len(proxy.pendingActions)+len(proxy.pendingCompletions)+len(proxy.documentGeneration) != 0 {
      t.Errorf("a request with the id %s left a record", id)
    }

    env := mustParseEnvelope(t, `{"jsonrpc":"2.0","id":`+id+`,"method":"`+methodFormatting+`","params":{"textDocument":{"uri":"`+stateDocument+`"}}}`)
    edit := proxy.documentGenerationFor(stateDocument)
    request, finish := proxy.beginLocalRequest(env, nil, edit)
    if len(proxy.pendingLocal) != 0 || request.Err() != nil {
      t.Errorf("a local request with the id %s was recorded or began cancelled", id)
    }
    proxy.completeFormattingRequest(request, finish, env, stateDocument, edit, "", false)
    want := &bytes.Buffer{}
    if err := WriteFrame(want, []byte(`{"jsonrpc":"2.0","id":`+id+`,"result":[{"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"newText":"formatted"}]}`)); err != nil {
      t.Fatal(err)
    }
    if output.String() != want.String() {
      t.Errorf("a formatting request with the id %s was answered with %q, want %q", id, output, want)
    }
    if request.Err() == nil {
      t.Errorf("a local request with the id %s kept its context after the reply", id)
    }

    response := `{"jsonrpc":"2.0","id":` + id + `,"result":null}`
    if handled, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, response), []byte(response)); handled || err != nil {
      t.Errorf("a response of the editor with the id %s: handled=%v err=%v, want it forwarded", id, handled, err)
    }
    if got := string(proxy.augmentUpstream(mustParseEnvelope(t, response), []byte(response))); got != response {
      t.Errorf("a response of upstream with the id %s became %s", id, got)
    }
  }
}
