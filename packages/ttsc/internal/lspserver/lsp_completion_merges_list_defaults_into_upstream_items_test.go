package lspserver

import (
  "encoding/json"
  "reflect"
  "testing"
)

// TestLSPCompletionMergesListDefaultsIntoUpstreamItems verifies what a default
// of the list becomes in the items of upstream before a plugin item joins them.
//
// The protocol merges "data" and "commitCharacters" only when "applyKind" asks
// for it. A value that is missing or null then takes the default whole, and a
// null default is no default. Upstream may send either null, and writing into
// the map that a null decodes to would end the server.
//
//  1. Merge one plugin item into a list that asks for both merges.
//  2. Repeat with a null default, a default without a merge, and a merge that
//     names no default.
//  3. Compare every item of upstream with an authored one.
//
// @evidence contracts/testing.md#behavioral-verification Each upstream item in the merged response carries the value that the protocol gives it, and the plugin item stays last with its own data.
// @evidence contracts/testing.md#independent-expectations The expected items are written out by hand from the ApplyKind rules of the protocol.
// @evidence contracts/testing.md#distinguishing-cases Items without the field, with a null one and with their own value stand in one list. A null default and a default that is not merged leave the items as they were.
// @evidence contracts/testing.md#execution-ownership The unit calls the real merge on authored JSON. No upstream compiler and no editor takes part.
func TestLSPCompletionMergesListDefaultsIntoUpstreamItems(t *testing.T) {
  for _, entry := range []struct {
    name string
    list string
    want string
  }{
    {
      name: "both merges",
      list: `{"itemDefaults":{"commitCharacters":["."],"data":{"kind":"list","id":1}},
        "applyKind":{"commitCharacters":2,"data":2,"insertTextFormat":1},
        "items":[{"label":"none"},{"label":"null","data":null},
          {"label":"own","commitCharacters":[",","."],"data":{"id":2}}]}`,
      want: `[{"label":"none","commitCharacters":["."],"data":{"kind":"list","id":1}},
        {"label":"null","commitCharacters":["."],"data":{"kind":"list","id":1}},
        {"label":"own","commitCharacters":[",","."],"data":{"kind":"list","id":2}}]`,
    },
    {
      name: "null default",
      list: `{"itemDefaults":{"data":null},"applyKind":{"data":2},
        "items":[{"label":"none"},{"label":"own","data":{"id":2}}]}`,
      want: `[{"label":"none","data":null},{"label":"own","data":{"id":2}}]`,
    },
    {
      name: "default without a merge",
      list: `{"itemDefaults":{"data":{"id":1}},"items":[{"label":"none"},{"label":"own","data":{"id":2}}]}`,
      want: `[{"label":"none"},{"label":"own","data":{"id":2}}]`,
    },
    {
      name: "merge without a default",
      list: `{"itemDefaults":{},"applyKind":{"data":2},"items":[{"label":"none"}]}`,
      want: `[{"label":"none"}]`,
    },
  } {
    body := []byte(`{"jsonrpc":"2.0","id":1,"result":` + entry.list + `}`)
    merged := mergeCompletionResponse(body, []LSPCompletionItem{{Insert: "plugin"}})
    var response struct {
      Result struct {
        Items []map[string]any `json:"items"`
      } `json:"result"`
    }
    if err := json.Unmarshal(merged, &response); err != nil {
      t.Fatalf("%s: decode the merged response: %v\n%s", entry.name, err, merged)
    }
    var want []map[string]any
    if err := json.Unmarshal([]byte(entry.want), &want); err != nil {
      t.Fatalf("%s: decode the expected items: %v", entry.name, err)
    }
    items := response.Result.Items
    if len(items) != len(want)+1 || items[len(want)]["insertText"] != "plugin" {
      t.Errorf("%s: the plugin item does not follow the items of upstream:\n%s", entry.name, merged)
      continue
    }
    if got := items[:len(want)]; !reflect.DeepEqual(got, want) {
      t.Errorf("%s: upstream items = %v, want %v", entry.name, got, want)
    }
  }
}
