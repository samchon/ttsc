package lspserver

import (
  "testing"
)

// TestLSPCompletionLeavesUpstreamErrorsAlone pins the negative twin.
//
// An upstream error is upstream's to report. Appending completions to it would
// turn a failure into a half-answer that looks like it worked, which is worse
// than the error the user was supposed to see.
//
// @evidence contracts/testing.md#behavioral-verification An upstream error response is returned byte for byte, and merging no items leaves the body unchanged.
// @evidence contracts/testing.md#independent-expectations The expected output is the input body itself.
// @evidence contracts/testing.md#distinguishing-cases An error body, an empty contribution, an unknown list default, a merged format default and lists of another shape, one row for each part, must not be rewritten.
// @evidence contracts/testing.md#execution-ownership This Go unit invokes the actual package-local merge function on authored JSON bodies and compares returned bytes to each original. It substitutes no seam and creates no directory or sidecar; no upstream compiler, editor, process or product host runs. The changing merge cases are owned by TestLSPCompletionMergesIntoUpstreamResponse.
func TestLSPCompletionLeavesUpstreamErrorsAlone(t *testing.T) {
  body := `{"jsonrpc":"2.0","id":1,"error":{"code":-32603,"message":"boom"}}`
  if got := string(mergeCompletionResponse([]byte(body), []LSPCompletionItem{{Insert: "x"}})); got != body {
    t.Errorf("an upstream error was rewritten:\n%s", got)
  }

  // Nothing to add is not a reason to rewrite a body either.
  plain := `{"jsonrpc":"2.0","id":1,"result":[]}`
  if got := string(mergeCompletionResponse([]byte(plain), nil)); got != plain {
    t.Errorf("an empty contribution rewrote the body:\n%s", got)
  }

  // A list default this host does not know, or one merged into every item, could
  // change what a plugin item inserts. A list whose shape is not the one of the
  // protocol cannot be extended either.
  for _, list := range []string{
    `5`,
    `{"items":{}}`,
    `{"itemDefaults":[],"items":[]}`,
    `{"itemDefaults":{},"applyKind":[],"items":[]}`,
    `{"itemDefaults":{},"applyKind":{"data":3},"items":[]}`,
    `{"itemDefaults":{},"applyKind":{"data":"merge"},"items":[]}`,
    `{"itemDefaults":{"data":{}},"applyKind":{"data":2},"items":[1]}`,
    `{"itemDefaults":{"data":{}},"applyKind":{"data":2},"items":[null]}`,
    `{"itemDefaults":{"data":{}},"applyKind":{"data":2},"items":[{"label":"a","data":1}]}`,
    `{"itemDefaults":{"data":1},"applyKind":{"data":2},"items":[{"label":"a","data":{}}]}`,
    `{"itemDefaults":{"commitCharacters":["."]},"applyKind":{"commitCharacters":2},"items":[{"label":"a","commitCharacters":"."}]}`,
    `{"itemDefaults":{"commitCharacters":"."},"applyKind":{"commitCharacters":2},"items":[{"label":"a","commitCharacters":["."]}]}`,
    `{"itemDefaults":{"futureDefault":1},"items":[]}`,
    `{"itemDefaults":{"insertTextFormat":2},"applyKind":{"insertTextFormat":2},"items":[]}`,
  } {
    body := `{"jsonrpc":"2.0","id":1,"result":` + list + `}`
    if got := string(mergeCompletionResponse([]byte(body), []LSPCompletionItem{{Insert: "x"}})); got != body {
      t.Errorf("a list that cannot be extended was rewritten:\n%s", got)
    }
  }
}
