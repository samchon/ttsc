package linthost

import (
  "slices"
  "strings"
  "testing"
)

// TestAsStringSliceRejectsNonArrayAndNonStringElements verifies rejection
// of a map and a string/integer array, plus empty/singleton acceptance.
//
// The mixed input requires an error naming index 1 after its valid first
// element. The literal one must survive the singleton conversion. These
// direct helper inputs use format.importOrder as an authored diagnostic
// label, not as a claim that it is a supported config property.
//
//  1. Convert the map and the mixed array, and require an error that names the
//     field, and the index of the wrong element.
//  2. Convert an empty and a singleton array and compare the results.
//
// @evidence contracts/testing.md#behavioral-verification asStringSlice rejects a map where a string array is required and rejects a mixed string/integer array, preserving field context and the invalid element index 1; empty and singleton arrays retain their values.
// @evidence contracts/testing.md#independent-expectations String-array config fields require the container and every element to have their declared types; the two authored malformed inputs establish independent rejection oracles.
// @evidence contracts/testing.md#distinguishing-cases Owns wrong-container and wrong-element branches, including a valid first element before the invalid second, plus accepted empty and singleton arrays with exact singleton preservation.
// @evidence contracts/testing.md#execution-ownership This discoverable Go unit passes authored map and array values directly to asStringSlice in the shared lint process, inspecting errors and returned elements without a fixture manifest, script evaluator or child process.
func TestAsStringSliceRejectsNonArrayAndNonStringElements(t *testing.T) {
  if _, err := asStringSlice("format.importOrder", map[string]any{}); err == nil || !strings.Contains(err.Error(), "format.importOrder") {
    t.Errorf("asStringSlice(map): want an error that names the field, got %v", err)
  }
  if _, err := asStringSlice("format.importOrder", []any{"ok", 42}); err == nil || !strings.Contains(err.Error(), "format.importOrder[1]") {
    t.Errorf("asStringSlice([]any{string, int}): want an error that names the field and index, got %v", err)
  }
  for _, want := range [][]string{{}, {"one"}} {
    input := []any{}
    for _, text := range want {
      input = append(input, text)
    }
    if got, err := asStringSlice("format.importOrder", input); err != nil || !slices.Equal(got, want) {
      t.Errorf("valid array %v: value=%v error=%v", input, got, err)
    }
  }
}
