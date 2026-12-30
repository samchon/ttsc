package lspserver

import (
  "encoding/json"
  "runtime"
  "strconv"
  "testing"
  "unsafe"
)

// TestLSPCompletionReadsTheCorpusWithoutACopy verifies that a completion request
// that offers nothing does not copy the corpus it reads.
//
// The editor asks for nearly every typed word. Each request copied every hint of
// every plugin before it looked at the cursor, and the proxy only reads them
// (#3614). An embedder still gets a copy it may change.
//
// The bytes decide, not the number of allocations. A request decodes JSON with
// pooled decoders, and a pool may drop what it holds: the race detector lets it
// drop one return in four at random. The number therefore moves without a copy.
//
//  1. Publish a corpus of a thousand hints through the source.
//  2. Request completion on a line without a trigger a hundred times. Require
//     fewer bytes than a hundred copies of the list, without its items, take.
//  3. Request it behind a trigger and require the published item.
//  4. Change what CompletionHints returned and require the item again.
//
// @evidence contracts/testing.md#behavioral-verification The real request helper answers over the shipped source, and the runtime counts the bytes it allocates.
// @evidence contracts/testing.md#independent-expectations The size of a hint times their number is the least a copy of the list can take. The offered item is an authored literal.
// @evidence contracts/testing.md#distinguishing-cases A copy of the list alone reaches the bound, and what one request decodes is a small part of it. The changed copy fails a source that lends its corpus to everyone.
// @evidence contracts/testing.md#execution-ownership This serial Go unit calls the request helper on supplied text. No producer, process or transport runs.
func TestLSPCompletionReadsTheCorpusWithoutACopy(t *testing.T) {
  const uri = "file:///project/src/main.ts"
  const text = "const plain = 1;\n/** @tag0 "
  const size, requests = 1000, 100
  plugin := NativeLSPPluginEntry{Binary: "producer"}
  source := &NativePluginSource{plugins: []NativeLSPPluginEntry{plugin}}
  hints := make([]LSPCompletionHint, size)
  for index := range hints {
    name := "tag" + strconv.Itoa(index)
    hints[index] = LSPCompletionHint{Scope: "jsdoc", After: "@" + name + " ", Items: []LSPCompletionItem{{Insert: name}}}
  }
  source.storeCompletionHints(plugin, 1, hints)
  proxy := &Proxy{source: source, documentText: map[string]*documentLines{uri: newDocumentLines(text)}}
  at := func(line, character int) Envelope {
    t.Helper()
    params, err := json.Marshal(map[string]any{
      "textDocument": map[string]any{"uri": uri},
      "position":     map[string]any{"line": line, "character": character},
    })
    if err != nil {
      t.Fatal(err)
    }
    return Envelope{Params: params}
  }

  plain := at(0, 5)
  var before, after runtime.MemStats
  runtime.ReadMemStats(&before)
  for range requests {
    if items := proxy.completionItemsFor(plain).items; len(items) != 0 {
      t.Fatalf("a line without a trigger offers %v", items)
    }
  }
  runtime.ReadMemStats(&after)
  const list = size * uint64(unsafe.Sizeof(LSPCompletionHint{}))
  used := (after.TotalAlloc - before.TotalAlloc) / requests
  t.Logf("a refused request allocates %d bytes, and a copy of the list takes %d", used, list)
  if used >= list {
    t.Errorf("a refused request over %d hints allocates %d bytes, and a copy of the list takes %d", size, used, list)
  }

  trigger := at(1, len("/** @tag0 "))
  offered := func() {
    t.Helper()
    if items := proxy.completionItemsFor(trigger).items; len(items) != 1 || items[0].Insert != "tag0" {
      t.Errorf("the trigger offers %v, want tag0", items)
    }
  }
  offered()
  copied := source.CompletionHints()
  copied[0].After, copied[0].Items[0].Insert = "@other ", "other"
  offered()
}
