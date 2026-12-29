package lspserver

import (
  "bytes"
  "testing"
)

// TestLSPFormattingRequestsNeedADocument verifies what the proxy does with a
// formatting request that names no document, and with edits that belong to
// another one.
//
// The proxy answers formatting itself because it holds the live text. Without a
// document it has nothing to format, and upstream can still report the mistake.
// The reply to a formatting request has no place for the edits of another file,
// so an editor would apply them to the wrong text.
//
//  1. Send requests whose params name no document, and require them forwarded
//     without a reply or a record.
//  2. Read the edits of a document from a workspace edit that has them, from one
//     that names another document, and from none.
//
// @evidence contracts/testing.md#behavioral-verification The handler reports each request as not handled, writes nothing and observes no document. The edits of the reply are those of the asked document alone.
// @evidence contracts/testing.md#independent-expectations The expected edits are literals of the unit.
// @evidence contracts/testing.md#distinguishing-cases Params without a document, with an empty one and of another JSON type stand beside each other. A null list of edits differs from a missing one.
// @evidence contracts/testing.md#execution-ownership The unit calls the real handler and the real selection of edits. No editor or upstream server is connected.
func TestLSPFormattingRequestsNeedADocument(t *testing.T) {
  output := &bytes.Buffer{}
  proxy := NewProxy(ProxyOptions{EditorOut: output, Source: &stateSource{}})
  for _, params := range []string{`{}`, `{"textDocument":{"uri":""}}`, `[]`} {
    body := `{"jsonrpc":"2.0","id":7,"method":"` + methodFormatting + `","params":` + params + `}`
    if handled, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); handled || err != nil {
      t.Errorf("params %s: handled=%v err=%v, want the request forwarded", params, handled, err)
    }
  }
  if output.Len() != 0 || len(proxy.pendingLocal) != 0 || len(proxy.documentGeneration) != 0 {
    t.Errorf("a request without a document was answered with %q or left a record", output)
  }

  changes := map[string][]LSPTextEdit{stateDocument: {{NewText: "own"}}, "file:///other.ts": {{NewText: "other"}}, "file:///null.ts": nil}
  for uri, want := range map[string]int{stateDocument: 1, "file:///absent.ts": 0, "file:///null.ts": 0} {
    edits := formattingTextEdits(&LSPWorkspaceEdit{Changes: changes}, uri)
    if edits == nil || len(edits) != want || want == 1 && edits[0].NewText != "own" {
      t.Errorf("the edits of %s are %v, want %d", uri, edits, want)
    }
  }
  if edits := formattingTextEdits(nil, stateDocument); edits == nil || len(edits) != 0 {
    t.Errorf("no workspace edit became %v, want an empty list", edits)
  }
}
