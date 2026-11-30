package linthost

import (
  "reflect"
  "strings"
  "testing"
)

// TestFormatBlockValidatesSortExports verifies opt-in activation, option
// forwarding and errors for malformed export sorting settings.
//
//  1. Expand configs with the key omitted, false, true and an options object.
//  2. Compare the resulting rule entries with the configured options.
//  3. Expand malformed configs and match the reported field names.
//
// @evidence contracts/testing.md#behavioral-verification Format block expansion activates only true and object values, forwards severity and line endings and rejects invalid option shapes.
// @evidence contracts/testing.md#independent-expectations The expected off-severity tuple and custom options follow the public config defaults and supplied values. Invalid entries must identify the affected export-sort field.
// @evidence contracts/testing.md#distinguishing-cases Omitted, false and true settings exercise separate enablement arms. Custom options exercise booleans, grouping and top-level settings, and malformed cases cover unknown keys and wrong types.
// @evidence contracts/testing.md#execution-ownership This Go unit calls the shared config expansion directly and observes its returned rule entries and errors in-process. The command test exercises the resulting sorter activation.
func TestFormatBlockValidatesSortExports(t *testing.T) {
  const rule = "format/sort-exports"
  for _, config := range []map[string]any{{}, {"sortExports": false}} {
    out, err := expandFormatBlock(config)
    if _, found := out[rule]; err != nil || found {
      t.Fatalf("sortExports should stay off for %v: found=%v, err=%v", config, found, err)
    }
  }
  out, err := expandFormatBlock(map[string]any{"sortExports": true})
  if want := []any{"off", map[string]any{}}; err != nil || !reflect.DeepEqual(out[rule], want) {
    t.Fatalf("sortExports true: entry=%#v, err=%v, want %#v", out[rule], err, want)
  }
  out, err = expandFormatBlock(map[string]any{
    "severity":  "warning",
    "endOfLine": "crlf",
    "sortExports": map[string]any{
      "order":         []any{"<TYPES>", "^[.]"},
      "caseSensitive": true,
      "exportedFirst": false,
    },
  })
  want := []any{"warning", map[string]any{
    "order":         []string{"<TYPES>", "^[.]"},
    "caseSensitive": true,
    "exportedFirst": false,
    "endOfLine":     "crlf",
  }}
  if err != nil || !reflect.DeepEqual(out[rule], want) {
    t.Fatalf("sortExports options: entry=%#v, err=%v, want %#v", out[rule], err, want)
  }
  for _, tc := range []struct {
    value any
    field string
  }{
    {3, "format.sortExports"},
    {map[string]any{"unknown": true}, "unknown"},
    {map[string]any{"order": []any{}}, "format.sortExports.order"},
    {map[string]any{"order": []any{false}}, "format.sortExports.order"},
    {map[string]any{"caseSensitive": "true"}, "format.sortExports.caseSensitive"},
    {map[string]any{"exportedFirst": 1}, "format.sortExports.exportedFirst"},
  } {
    _, err := expandFormatBlock(map[string]any{"sortExports": tc.value})
    if err == nil || !strings.Contains(err.Error(), tc.field) {
      t.Errorf("sortExports=%v: got %v, want an error naming %s", tc.value, err, tc.field)
    }
  }
}
