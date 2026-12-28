package driver_test

import (
  "encoding/json"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLSPProxyLeavesCompletionAloneOutsideJSDoc Verifies that a line-comment trigger leaves the upstream completion response unchanged.
//
// The same hint and trigger as the positive sibling isolate comment scope.
//
// 1. Open a document with the hint trigger in a line comment and request completion.
// 2. Answer upstream with one compiler item and assert the editor receives the original bytes.
//
// @evidence contracts/testing.md#behavioral-verification A line-comment trigger leaves the upstream completion response unchanged.
// @evidence contracts/testing.md#independent-expectations The authored original response is expected because the trigger is outside JSDoc scope.
// @evidence contracts/testing.md#distinguishing-cases The same hint and trigger as the positive sibling isolate comment scope.
// @evidence contracts/testing.md#execution-ownership An embedder source and Go pipe proxy execute one completion exchange without a server process. Go discovers TestLSPProxyLeavesCompletionAloneOutsideJSDoc under ./test/driver.
func TestLSPProxyLeavesCompletionAloneOutsideJSDoc(t *testing.T) {
  h := newProxyHarness(t, &completionHintPluginSource{PluginSource: driver.NullPluginSource{}})

  open, err := json.Marshal(map[string]any{
    "jsonrpc": "2.0",
    "method":  "textDocument/didOpen",
    "params": map[string]any{
      "textDocument": map[string]any{"uri": "file:///a.ts", "version": 1, "languageId": "typescript", "text": "// @evidence \nexport {};\n"},
    },
  })
  if err != nil {
    t.Fatal(err)
  }
  h.sendEditor(open)
  _ = h.recvUpstream()

  request := []byte(`{"jsonrpc":"2.0","id":6,"method":"textDocument/completion","params":{"textDocument":{"uri":"file:///a.ts"},"position":{"line":0,"character":13}}}`)
  h.sendEditor(request)
  _ = h.recvUpstream()

  response := []byte(`{"jsonrpc":"2.0","id":6,"result":[{"label":"tsgo-item"}]}`)
  h.sendUpstream(response)
  if got := h.recvEditor(); string(got) != string(response) {
    t.Fatalf("a line comment is not a JSDoc scope; upstream answer must be untouched:\n%s", got)
  }
}
