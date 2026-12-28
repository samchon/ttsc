package linthost

import (
  "encoding/json"
  "strings"
  "testing"
)

// TestAsIntAcceptsAllIntegerTypesAndRejectsFractional verifies an integer
// option takes the number forms a config decodes to, and no other value.
//
// JSON, a script config and a default each hand over another Go type. A
// fraction that lost its rest would configure a number nobody wrote.
//
//  1. Convert `int`, `int32`, `int64`, a whole `float64` and a whole
//     `json.Number`, and compare the values.
//  2. Convert two fractions and a string, and require an error that names the
//     field.
//
// @evidence contracts/testing.md#behavioral-verification asInt converts int(80), int32(80), int64(100), integral float64(80), and integer json.Number(80), but rejects fractional float64, fractional json.Number and string input with an error that names the field.
// @evidence contracts/testing.md#independent-expectations An integer config option preserves exact integer values and rejects fractional or nonnumeric representations; authored 80 and 100 literals supply expectations without using the conversion helper.
// @evidence contracts/testing.md#distinguishing-cases Owns three native integer forms, integral float and JSON text, two fractional representations, and unsupported string, contrasting accepted numeric representations with truncation and coercion defects.
// @evidence contracts/testing.md#execution-ownership This discoverable Go unit calls asInt directly on native numbers, authored json.Number values and a string in the shared lint test process; its returned values and errors require neither JSON file loading nor a child compiler.
func TestAsIntAcceptsAllIntegerTypesAndRejectsFractional(t *testing.T) {
  for _, row := range []struct {
    input any
    want  int
  }{
    {int(80), 80},
    {int32(80), 80},
    {int64(100), 100},
    {float64(80), 80},
    {json.Number("80"), 80},
  } {
    if got, err := asInt("field", row.input); err != nil || got != row.want {
      t.Errorf("asInt(%T(%v)): value=%d error=%v, want %d", row.input, row.input, got, err, row.want)
    }
  }
  for _, input := range []any{float64(3.7), json.Number("3.5"), "eighty"} {
    if got, err := asInt("field", input); err == nil || !strings.Contains(err.Error(), "field") {
      t.Errorf("asInt(%T(%v)): value=%d error=%v, want an error that names the field", input, input, got, err)
    }
  }
}
