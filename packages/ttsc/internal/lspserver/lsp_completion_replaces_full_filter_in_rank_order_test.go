package lspserver

import (
  "encoding/json"
  "slices"
  "testing"
)

type rankedCompletionHintSource struct{ NullPluginSource }

func (rankedCompletionHintSource) CompletionHints() []LSPCompletionHint {
  return []LSPCompletionHint{{
    Scope: "jsdoc",
    After: "@evidence ",
    Items: []LSPCompletionItem{
      {Insert: "docs/stable.md", Label: "stable"},
      {Insert: "docs/derived.md"},
    },
  }}
}

// TestLSPCompletionReplacesFullFilterInRankOrder verifies path completion edits.
//
// A completion label containing slashes cannot rely on the editor's default
// word range: replacing only the last segment of `文档/sp` would duplicate the
// path prefix. The range is measured in UTF-16 units, and explicit sort keys
// must order the supplied items. This unit observes returned edits and keys,
// not a client's sorting or application of those edits.
//
//  1. Match two ranked hints after a non-BMP character and a CJK path prefix.
//  2. Merge them into an authored null completion response.
//  3. Assert both text edits replace the full filter and sort in slice order.
//  4. Merge eleven items and assert the third still sorts before the eleventh.
//
// @evidence contracts/testing.md#behavioral-verification Two ranked hints after a non-BMP character and a CJK path prefix merge into a null upstream response as text edits that replace the full filter, in publisher order.
// @evidence contracts/testing.md#independent-expectations Literal UTF-16 columns 17..22 and ordered insertion strings docs/stable.md then docs/derived.md are independent expected values; sort-key ordering is compared separately. FilterText equality with NewText is a consistency check, not an independent content oracle.
// @evidence contracts/testing.md#distinguishing-cases A path filter containing slashes and wide characters distinguishes a full-filter range from a last-segment range.
// @evidence contracts/testing.md#execution-ownership This Go unit invokes actual Proxy.completionItemsFor and mergeCompletionResponseWithRequest on an owned hint source, supplied document map and authored JSON. It decodes the returned edits and keys; no directory, sidecar, compiler, process, installed consumer or LSP transport runs, and editor sorting/application is unobserved.
func TestLSPCompletionReplacesFullFilterInRankOrder(t *testing.T) {
  const uri = "file:///project/src/main.ts"
  const text = "/** 😀 @evidence 文档/sp"
  proxy := &Proxy{
    source:       rankedCompletionHintSource{},
    documentText: map[string]*documentLines{uri: newDocumentLines(text)},
  }
  params, _ := json.Marshal(map[string]any{
    "textDocument": map[string]any{"uri": uri},
    "position":     map[string]any{"line": 0, "character": 22},
  })
  pending := proxy.completionItemsFor(Envelope{Params: params})
  if len(pending.items) != 2 {
    t.Fatalf("matched %d completion items, want 2", len(pending.items))
  }

  merged := mergeCompletionResponseWithRequest(
    []byte(`{"jsonrpc":"2.0","id":1,"result":null}`),
    pending,
  )
  var response struct {
    Result struct {
      Items []struct {
        FilterText string `json:"filterText"`
        SortText   string `json:"sortText"`
        TextEdit   struct {
          Range   LSPRange `json:"range"`
          NewText string   `json:"newText"`
        } `json:"textEdit"`
      } `json:"items"`
    } `json:"result"`
  }
  if err := json.Unmarshal(merged, &response); err != nil {
    t.Fatalf("decode merged completion response: %v\n%s", err, merged)
  }
  if len(response.Result.Items) != 2 {
    t.Fatalf("merged %d completion items, want 2", len(response.Result.Items))
  }
  wantInsertions := []string{"docs/stable.md", "docs/derived.md"}
  for index, item := range response.Result.Items {
    if item.TextEdit.NewText != wantInsertions[index] {
      t.Errorf("item %d inserted text = %q, want %q", index, item.TextEdit.NewText, wantInsertions[index])
    }
    if item.TextEdit.Range.Start != (LSPPosition{Line: 0, Character: 17}) ||
      item.TextEdit.Range.End != (LSPPosition{Line: 0, Character: 22}) {
      t.Errorf("item %d replacement range = %+v, want character 17..22", index, item.TextEdit.Range)
    }
    if item.FilterText != item.TextEdit.NewText {
      t.Errorf("item %d filterText = %q, want inserted text %q", index, item.FilterText, item.TextEdit.NewText)
    }
  }
  if response.Result.Items[0].SortText >= response.Result.Items[1].SortText {
    t.Errorf(
      "sort keys %q, %q do not preserve publisher order",
      response.Result.Items[0].SortText,
      response.Result.Items[1].SortText,
    )
  }

  // A client compares the keys as text, so the eleventh must follow the third.
  merged = mergeCompletionResponse(
    []byte(`{"jsonrpc":"2.0","id":1,"result":null}`),
    slices.Repeat([]LSPCompletionItem{{Insert: "item"}}, 11),
  )
  if err := json.Unmarshal(merged, &response); err != nil || len(response.Result.Items) != 11 {
    t.Fatalf("decode eleven merged items: %v\n%s", err, merged)
  }
  if third, last := response.Result.Items[2].SortText, response.Result.Items[10].SortText; third >= last {
    t.Errorf("sort key %q of the third item is not before %q of the eleventh", third, last)
  }
}
