package lspserver

import (
  "encoding/json"
  "errors"
  "io"
  "testing"
)

// TestLSPDocumentNotificationsDecodeOnce verifies one document notification is
// decoded once, and what the proxy keeps when it cannot be decoded.
//
// Every handler of a notification used to decode it for itself, so opening a
// document built its whole text twice.
//
//  1. Open, edit, save and close one document and count the decodes of each.
//  2. Require the text and the dirty state each of them leaves.
//  3. Send an edit whose changes cannot be read and require that the proxy no
//     longer trusts its text of that document.
//
// @evidence contracts/testing.md#behavioral-verification The real handler runs on authored envelopes; the proxy's own decode parameter counts, and the cached text and dirty state are read after every step.
// @evidence contracts/testing.md#independent-expectations One decode per message, the authored texts and the dirty states are literals.
// @evidence contracts/testing.md#distinguishing-cases Each of the four methods had two decoding handlers. The unreadable edit still names its document, a notification without one changes nothing.
// @evidence contracts/testing.md#execution-ownership In-package Go unit on discarded streams; it starts no process.
func TestLSPDocumentNotificationsDecodeOnce(t *testing.T) {
  const uri = "untitled:a.ts"
  proxy := NewProxy(ProxyOptions{EditorOut: io.Discard, UpstreamIn: io.Discard})
  decodes := 0
  proxy.decodeParams = func(data []byte, value any) error {
    decodes++
    return json.Unmarshal(data, value)
  }
  for _, step := range []struct {
    method, params string
    text           string
    held, dirty    bool
    decodes        int
  }{
    {method: methodDidOpen, params: `{"textDocument":{"uri":"untitled:a.ts","version":1,"text":"let a;"}}`, text: "let a;", held: true, dirty: true, decodes: 1},
    {method: methodDidChange, params: `{"textDocument":{"uri":"untitled:a.ts","version":2},"contentChanges":[{"range":{"start":{"line":0,"character":4},"end":{"line":0,"character":5}},"text":"b"}]}`, text: "let b;", held: true, dirty: true, decodes: 1},
    {method: methodDidSave, params: `{"textDocument":{"uri":"untitled:a.ts"}}`, text: "let b;", held: true, decodes: 1},
    {method: methodDidChange, params: `{"textDocument":{"version":3},"contentChanges":[{"text":"let c;"}]}`, text: "let b;", held: true, decodes: 1},
    {method: methodDidChange, params: `{"textDocument":{"uri":"untitled:a.ts","version":3},"contentChanges":[{"text":7}]}`, dirty: true, decodes: 1},
    {method: methodDidChange, params: `{"textDocument":{"uri":"untitled:a.ts","version":4},"contentChanges":[{"text":"let d;"}]}`, text: "let d;", held: true, dirty: true, decodes: 1},
    {method: methodDidClose, params: `{"textDocument":{"uri":"untitled:a.ts"}}`, decodes: 1},
  } {
    decodes = 0
    env := Envelope{JSONRPC: "2.0", Method: step.method, Params: json.RawMessage(step.params)}
    if handled, err := proxy.handleEditorEnvelope(env, nil); handled || err != nil {
      t.Fatalf("%s %s: handled=%v err=%v", step.method, step.params, handled, err)
    }
    if decodes != step.decodes {
      t.Errorf("%s was decoded %d times, want %d", step.method, decodes, step.decodes)
    }
    if text, held := proxy.cachedDocumentText(uri); text != step.text || held != step.held {
      t.Errorf("after %s %s the text is %q (held=%v), want %q (held=%v)", step.method, step.params, text, held, step.text, step.held)
    }
    if dirty := proxy.isDocumentDirty(uri); dirty != step.dirty {
      t.Errorf("after %s %s dirty=%v, want %v", step.method, step.params, dirty, step.dirty)
    }
  }

  // A save that cannot be read may be any document, so the daemon reloads.
  saves := &incrementalSaveSource{}
  proxy = NewProxy(ProxyOptions{EditorOut: io.Discard, UpstreamIn: io.Discard, Source: saves})
  proxy.decodeParams = func([]byte, any) error { return errors.New("unreadable") }
  if _, err := proxy.handleEditorEnvelope(Envelope{JSONRPC: "2.0", Method: methodDidSave}, nil); err != nil {
    t.Fatal(err)
  }
  if len(saves.calls) != 1 || len(saves.calls[0]) != 0 {
    t.Fatalf("an unreadable save invalidated %q, want one full invalidation", saves.calls)
  }
}
