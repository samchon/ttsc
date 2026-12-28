package lspserver

import (
  "bytes"
  "context"
  "encoding/json"
  "testing"
  "testing/synctest"
)

// lateCodeActionSource counts what it is asked for, and answers only once the
// editor has cancelled the request when it waits for that.
type lateCodeActionSource struct {
  NullPluginSource
  waits bool
  asked int
}

func (source *lateCodeActionSource) codeActionsFor(request context.Context, _ string, _ LSPRange, _ LSPCodeActionContext) []LSPCodeAction {
  source.asked++
  if source.waits {
    <-request.Done()
  }
  return []LSPCodeAction{{Title: "late"}}
}

func (*lateCodeActionSource) executeCommandFor(context.Context, string, []json.RawMessage, string, bool) (*LSPWorkspaceEdit, error) {
  return nil, ErrCommandNotHandled
}

// TestLSPCodeActionsAreNotAskedForARequestThatEnded verifies that a code action
// request which ended before the plugins answered costs no plugin work and gets
// no second reply.
//
// Asking a plugin can load a whole Program. The request runs beside the traffic
// of the editor, so a cancellation or an edit can arrive before the plugins are
// asked, and the answer of a plugin can arrive after one.
//
//  1. Ask for the actions of a live request, a cancelled one and one whose
//     document was edited. Require that only the live one reaches the source.
//  2. Answer a request for upstream, cancel it while the source works, and let
//     the source return its actions.
//  3. Require upstream's own answer as the only reply.
//
// @evidence contracts/testing.md#behavioral-verification The source counts its questions, and the editor receives one frame with the bytes of the answer that upstream gave.
// @evidence contracts/testing.md#independent-expectations The counts and the frame are literals. The actions of the source have a title that must not appear.
// @evidence contracts/testing.md#distinguishing-cases The three requests differ only in the cancellation and the edit. The late answer has actions, so a lost check would write a second reply.
// @evidence contracts/testing.md#execution-ownership The unit drives the real request bookkeeping in a synctest bubble with a source of its own. No plugin process, upstream server or editor runs.
func TestLSPCodeActionsAreNotAskedForARequestThatEnded(t *testing.T) {
  source := &lateCodeActionSource{}
  proxy := NewProxy(ProxyOptions{EditorOut: &bytes.Buffer{}, Source: source})
  live := pendingCodeActionRequest{uri: stateDocument, generation: proxy.documentGenerationFor(stateDocument)}
  cancelled, cancel := context.WithCancel(t.Context())
  cancel()
  if actions := proxy.sourceCodeActions(cancelled, live); actions != nil || source.asked != 0 {
    t.Errorf("a cancelled request asked the source %d times and got %v", source.asked, actions)
  }
  if actions := proxy.sourceCodeActions(t.Context(), live); len(actions) != 1 || source.asked != 1 {
    t.Errorf("a live request asked the source %d times and got %v", source.asked, actions)
  }
  if _, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, stateEdit), []byte(stateEdit)); err != nil {
    t.Fatal(err)
  }
  if actions := proxy.sourceCodeActions(t.Context(), live); actions != nil || source.asked != 1 {
    t.Errorf("a request for an edited document asked the source %d times and got %v", source.asked, actions)
  }

  synctest.Test(t, func(t *testing.T) {
    output := &bytes.Buffer{}
    proxy := NewProxy(ProxyOptions{EditorOut: output, Source: &lateCodeActionSource{waits: true}})
    send := func(body string) {
      t.Helper()
      if handled, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); handled || err != nil {
        t.Fatalf("%s: handled=%v err=%v, want it forwarded", body, handled, err)
      }
    }
    send(`{"jsonrpc":"2.0","id":7,"method":"textDocument/codeAction","params":{"textDocument":{"uri":"` + stateDocument + `"},"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"context":{"diagnostics":[]}}}`)
    const answer = `{"jsonrpc":"2.0","id":7,"result":[{"title":"upstream"}]}`
    if passed := proxy.augmentUpstream(mustParseEnvelope(t, answer), []byte(answer)); passed != nil {
      t.Fatalf("the answer passed before the plugins were asked: %s", passed)
    }
    synctest.Wait()
    send(`{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":7}}`)
    synctest.Wait()
    want := &bytes.Buffer{}
    if err := WriteFrame(want, []byte(answer)); err != nil {
      t.Fatal(err)
    }
    if output.String() != want.String() {
      t.Errorf("the cancelled request was answered with %q, want %q", output, want)
    }
  })
}
