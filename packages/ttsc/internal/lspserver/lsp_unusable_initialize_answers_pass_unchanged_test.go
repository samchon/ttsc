package lspserver

import (
  "io"
  "testing"
)

// TestLSPUnusableInitializeAnswersPassUnchanged verifies an answer to initialize
// that holds no capabilities to extend.
//
// The capabilities of the plugins are merged into an object that upstream sends.
// When upstream failed, or sent something else, the editor has to see just that.
// An invented result would tell it that the session started.
//
//  1. Send an initialize request through a proxy whose source offers a command.
//  2. Answer with an error, with a value of another type and with null.
//  3. Require the same bytes each time.
//
// @evidence contracts/testing.md#behavioral-verification Each answer leaves the proxy byte for byte as upstream wrote it.
// @evidence contracts/testing.md#independent-expectations The expected bytes are the input itself.
// @evidence contracts/testing.md#distinguishing-cases The source has a command to announce, so an answer that could be extended would change. The rows differ in the kind of answer.
// @evidence contracts/testing.md#execution-ownership The unit calls the real request and response handlers. No upstream server or editor is connected.
func TestLSPUnusableInitializeAnswersPassUnchanged(t *testing.T) {
  for _, answer := range []string{
    `"error":{"code":-32603,"message":"no project"}`,
    `"result":"started"`,
    `"result":null`,
  } {
    proxy := NewProxy(ProxyOptions{EditorOut: io.Discard, Source: capabilityProducer{commands: []string{"ttsc.lint.fixAll"}}})
    request := mustParseEnvelope(t, `{"jsonrpc":"2.0","id":4,"method":"initialize","params":{"capabilities":{}}}`)
    if handled, err := proxy.handleEditorEnvelope(request, nil); handled || err != nil {
      t.Fatalf("initialize was kept from the server: %v, %v", handled, err)
    }
    body := `{"jsonrpc":"2.0","id":4,` + answer + `}`
    if got := string(proxy.augmentUpstream(mustParseEnvelope(t, body), []byte(body))); got != body {
      t.Errorf("the answer %s became %s", body, got)
    }
  }
}
