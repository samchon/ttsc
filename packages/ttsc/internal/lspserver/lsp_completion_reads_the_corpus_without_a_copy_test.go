package lspserver

import (
  "encoding/json"
  "strconv"
  "testing"
)

// TestLSPCompletionReadsTheCorpusWithoutACopy verifies that the cost of a
// completion request that offers nothing does not follow the size of the corpus.
//
// The editor asks for nearly every typed word. Each request copied every hint of
// every plugin before it looked at the cursor, and the proxy only reads them
// (#3614). An embedder still gets a copy it may change.
//
//  1. Publish a corpus of one hint and one of a thousand through the source.
//  2. Request completion on a line without a trigger and require the same number
//     of allocations.
//  3. Request it behind a trigger and require the published item.
//  4. Change what CompletionHints returned and require the item again.
//
// @evidence contracts/testing.md#behavioral-verification The real request helper answers over the shipped source, and the runtime counts its allocations.
// @evidence contracts/testing.md#independent-expectations The small corpus is the measure of the large one, and the offered item is an authored literal.
// @evidence contracts/testing.md#distinguishing-cases The corpora differ a thousandfold, so one copied slice per hint shows. The changed copy fails a source that lends its corpus to everyone.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the request helper on supplied text. No producer, process or transport runs.
func TestLSPCompletionReadsTheCorpusWithoutACopy(t *testing.T) {
  const uri = "file:///project/src/main.ts"
  const text = "const plain = 1;\n/** @tag0 "
  open := func(size int) (*NativePluginSource, func(line, character int) []LSPCompletionItem) {
    plugin := NativeLSPPluginEntry{Binary: "producer"}
    source := &NativePluginSource{plugins: []NativeLSPPluginEntry{plugin}}
    hints := make([]LSPCompletionHint, size)
    for index := range hints {
      name := "tag" + strconv.Itoa(index)
      hints[index] = LSPCompletionHint{Scope: "jsdoc", After: "@" + name + " ", Items: []LSPCompletionItem{{Insert: name}}}
    }
    source.storeCompletionHints(plugin, 1, hints)
    proxy := &Proxy{source: source, documentText: map[string]*documentLines{uri: newDocumentLines(text)}}
    return source, func(line, character int) []LSPCompletionItem {
      params, _ := json.Marshal(map[string]any{
        "textDocument": map[string]any{"uri": uri},
        "position":     map[string]any{"line": line, "character": character},
      })
      return proxy.completionItemsFor(Envelope{Params: params}).items
    }
  }
  _, small := open(1)
  source, large := open(1000)
  refused := func(request func(line, character int) []LSPCompletionItem) float64 {
    return testing.AllocsPerRun(100, func() {
      if items := request(0, 5); len(items) != 0 {
        t.Fatalf("a line without a trigger offers %v", items)
      }
    })
  }
  if one, thousand := refused(small), refused(large); one != thousand {
    t.Errorf("a refused request over 1000 hints allocates %v times, over one hint %v times", thousand, one)
  }
  offered := func() {
    t.Helper()
    if items := large(1, len("/** @tag0 ")); len(items) != 1 || items[0].Insert != "tag0" {
      t.Errorf("the trigger offers %v, want tag0", items)
    }
  }
  offered()
  copied := source.CompletionHints()
  copied[0].After, copied[0].Items[0].Insert = "@other ", "other"
  offered()
}
