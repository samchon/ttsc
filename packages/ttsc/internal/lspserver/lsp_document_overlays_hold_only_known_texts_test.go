package lspserver

import (
  "io"
  "slices"
  "testing"
)

// TestLSPDocumentOverlaysHoldOnlyKnownTexts verifies which buffers a resident
// plugin reads in place of the files on disk.
//
// The proxy follows the edits of a document from the text it was opened with. An
// edit that it cannot place loses that text, though the document stays edited.
// An overlay with an empty or old text would then make the plugin judge a file
// that nobody wrote.
//
//  1. Edit one document as a whole, and another one by a range without a text
//     to apply it to. Keep a third one as its file is.
//  2. Require an overlay for the first document alone.
//
// @evidence contracts/testing.md#behavioral-verification The proxy lists one overlay with the address and the text of the document that it can follow.
// @evidence contracts/testing.md#independent-expectations The expected address and text are literals.
// @evidence contracts/testing.md#distinguishing-cases Both edited documents are dirty and differ only in whether their text is known. The third one is known and clean.
// @evidence contracts/testing.md#execution-ownership The unit sends real notifications to the real proxy and calls the provider that a resident plugin gets. No plugin process runs.
func TestLSPDocumentOverlaysHoldOnlyKnownTexts(t *testing.T) {
  proxy := NewProxy(ProxyOptions{EditorOut: io.Discard})
  if overlays := proxy.documentOverlays(); len(overlays) != 0 {
    t.Fatalf("a session without documents has the overlays %v", overlays)
  }
  proxy.documentText["file:///clean.ts"] = newDocumentLines("clean")
  for _, body := range []string{
    stateEdit,
    `{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":"file:///unknown.ts","version":2},"contentChanges":[{"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"text":"x"}]}}`,
  } {
    if _, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); err != nil {
      t.Fatal(err)
    }
  }
  if !proxy.isDocumentDirty("file:///unknown.ts") {
    t.Fatal("an edit that lost its text left its document clean")
  }
  if overlays := proxy.documentOverlays(); !slices.Equal(overlays, []DocumentOverlay{{URI: stateDocument, Text: "edited"}}) {
    t.Errorf("the overlays are %v, want the edited document alone", overlays)
  }
}
