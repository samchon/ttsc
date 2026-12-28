package lspserver

import (
  "encoding/json"
  "slices"
  "strings"
  "testing"
)

// TestLSPCompletionMergesIntoUpstreamResponse checks three authored response shapes.
//
// A bare item array, a CompletionList and null must accept the supplied hint.
// This unit checks ordered labels and isIncomplete, then checks the label
// fallback and insertText in a null-result merge. It does not run tsgo or an
// editor, or assert preservation of every upstream item or envelope field.
//
//  1. Merge into each of the three shapes.
//  2. Assert the literal upstream and plugin label order for each shape.
//  3. Assert the supplied list's true flag and array/null false flags.
//
// @evidence contracts/testing.md#behavioral-verification Actual mergeCompletionResponse calls produce the literal ordered labels for an authored bare array, CompletionList and null result; the list's true isIncomplete survives and array/null yield false. A separate null-result call asserts the supplied Insert becomes label and insertText. Other item and envelope fields are not compared.
// @evidence contracts/testing.md#independent-expectations The expected label lists and incompleteness are literals per response shape.
// @evidence contracts/testing.md#distinguishing-cases Each of the three upstream shapes takes a different decode path, so a merge that handled only one drops items in the others.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the actual package-local merge function with authored JSON bytes and one supplied item, then decodes the returned bytes. It creates no filesystem fixture, substitutes no operation and starts no compiler, process or product host; upstream response production and editor handling are outside its observations.
func TestLSPCompletionMergesIntoUpstreamResponse(t *testing.T) {
  items := []LSPCompletionItem{{Insert: "pricing", Detail: "Pricing"}}

  cases := []struct {
    name       string
    body       string
    wantLabels []string
    incomplete bool
  }{
    {
      name:       "bare array",
      body:       `{"jsonrpc":"2.0","id":1,"result":[{"label":"toString"}]}`,
      wantLabels: []string{"toString", "pricing"},
    },
    {
      name:       "completion list preserves isIncomplete",
      body:       `{"jsonrpc":"2.0","id":1,"result":{"isIncomplete":true,"items":[{"label":"toString"}]}}`,
      wantLabels: []string{"toString", "pricing"},
      incomplete: true,
    },
    {
      // A null response has no upstream item to retain.
      name:       "null result",
      body:       `{"jsonrpc":"2.0","id":1,"result":null}`,
      wantLabels: []string{"pricing"},
    },
  }
  for _, entry := range cases {
    merged := mergeCompletionResponse([]byte(entry.body), items)
    var decoded struct {
      Result struct {
        IsIncomplete bool `json:"isIncomplete"`
        Items        []struct {
          Label      string `json:"label"`
          InsertText string `json:"insertText"`
          Detail     string `json:"detail"`
        } `json:"items"`
      } `json:"result"`
    }
    if err := json.Unmarshal(merged, &decoded); err != nil {
      t.Fatalf("%s: merged body is not valid JSON: %v\n%s", entry.name, err, merged)
    }
    labels := []string{}
    for _, item := range decoded.Result.Items {
      labels = append(labels, item.Label)
    }
    if !slices.Equal(labels, entry.wantLabels) {
      t.Errorf("%s: merged labels %v, want %v", entry.name, labels, entry.wantLabels)
    }
    if decoded.Result.IsIncomplete != entry.incomplete {
      t.Errorf(
        "%s: isIncomplete = %v, want %v — the flag is upstream's to own",
        entry.name, decoded.Result.IsIncomplete, entry.incomplete,
      )
    }
  }

  // A hint with no Label falls back to Insert, because the editor lists Label
  // and an empty one renders as a blank row.
  merged := mergeCompletionResponse([]byte(`{"jsonrpc":"2.0","id":1,"result":null}`), items)
  if !strings.Contains(string(merged), `"label":"pricing"`) {
    t.Errorf("an item without a Label must fall back to Insert:\n%s", merged)
  }
  if !strings.Contains(string(merged), `"insertText":"pricing"`) {
    t.Errorf("insertText must carry Insert:\n%s", merged)
  }
}
