package lspserver

import (
  "encoding/json"
  "slices"
  "testing"
)

// TestLSPCompletionRequestsWithoutAPlaceKeepNothing verifies that a completion
// request always goes to upstream, and that the plugin's items wait for the
// response only when the proxy can tell where the cursor is.
//
// Items kept for a request that names no text would join the answer to another
// place. A request without an id has no response that could take them.
//
//  1. Open one document that ends inside a JSDoc tag.
//  2. Send requests without an id, without readable params, and for places that
//     no open document holds.
//  3. Send the request that names the tag.
//  4. Assert that each one is forwarded and that only the last keeps items.
//
// @evidence contracts/testing.md#behavioral-verification Each call of handleCompletionRequest reports that the request is not handled here, and the table of waiting contributions holds an entry only for the valid request.
// @evidence contracts/testing.md#independent-expectations The expected key is the literal id of the valid request, and the expected item is the one that the hint of the unit declares.
// @evidence contracts/testing.md#distinguishing-cases The refused rows differ from the accepted request in one part each: the id, the params, the document, the line, the column or the scope.
// @evidence contracts/testing.md#execution-ownership The unit calls the real request handler with a supplied document and a hint source of its own. No editor and no upstream server is connected.
func TestLSPCompletionRequestsWithoutAPlaceKeepNothing(t *testing.T) {
  const uri = "file:///project/main.ts"
  proxy := &Proxy{
    source: nearestCompletionHintSource{},
    documentText: map[string]*documentLines{
      uri: newDocumentLines("const at = \"@\";\n/** @pa"),
    },
  }
  params := func(uri string, line int, character int) json.RawMessage {
    raw, err := json.Marshal(map[string]any{
      "textDocument": map[string]any{"uri": uri},
      "position":     map[string]any{"line": line, "character": character},
    })
    if err != nil {
      t.Fatal(err)
    }
    return raw
  }
  id := json.RawMessage(`7`)
  for name, env := range map[string]Envelope{
    "no id":                {Params: params(uri, 1, 7)},
    "no params":            {ID: id},
    "params of no object":  {ID: id, Params: json.RawMessage(`[]`)},
    "unknown document":     {ID: id, Params: params("file:///project/other.ts", 1, 7)},
    "line behind the text": {ID: id, Params: params(uri, 2, 0)},
    "column behind a line": {ID: id, Params: params(uri, 1, 8)},
    "column before a line": {ID: id, Params: params(uri, 1, -1)},
    "string literal":       {ID: id, Params: params(uri, 0, 13)},
  } {
    if handled, err := proxy.handleCompletionRequest(env); handled || err != nil {
      t.Errorf("%s: handled=%v err=%v, want the request forwarded", name, handled, err)
    }
    if len(proxy.pendingCompletions) != 0 {
      t.Errorf("%s: kept %v, want nothing", name, proxy.pendingCompletions)
      proxy.pendingCompletions = nil
    }
  }

  env := Envelope{ID: id, Params: params(uri, 1, 7)}
  if handled, err := proxy.handleCompletionRequest(env); handled || err != nil {
    t.Errorf("a valid request: handled=%v err=%v, want it forwarded", handled, err)
  }
  if kept := proxy.pendingCompletions[env.IDKey()].items; !slices.Equal(inserts(kept), []string{"near"}) {
    t.Errorf("a valid request kept %v, want the item of its hint", kept)
  }
}
