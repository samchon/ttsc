package linthost

import (
  "encoding/json"
  "reflect"
  "testing"
)

// TestDecodeConfigJSONKeepsOptionSlots verifies that the option slots of a rule
// keep their text while everything else becomes ordinary values.
//
// Decoding a slot into a map would lose the member order that rules with
// ordered options read.
//
//  1. Decode tuples with space around every value. Object, array and string
//     slots keep their bytes, a null slot is nil, and the severity is a value.
//  2. Decode rules, members and roots of another kind. They keep the values
//     encoding/json gives, for the config boundary to refuse.
//  3. Decode a number no float64 holds in each position that takes a value, and
//     broken text. Each is an error.
//
// @evidence contracts/testing.md#behavioral-verification JSON configs and evaluated configs both reach the store through this decoder.
// @evidence contracts/testing.md#independent-expectations The expected slots repeat the literal text of the input, with members in an order that a map would sort.
// @evidence contracts/testing.md#distinguishing-cases A null slot differs from a string that spells null, and the unrepresentable number is placed at the root, in a member, in a severity and in a tuple, where another call decodes it each time.
// @evidence contracts/testing.md#execution-ownership Pure table rows of one package function.
func TestDecodeConfigJSONKeepsOptionSlots(t *testing.T) {
  rules := func(entry any) any {
    return map[string]any{"rules": map[string]any{"a": entry}}
  }
  for _, row := range []struct {
    text string
    want any
  }{
    {
      text: " { \"rules\" : { \"a\" : [ \"error\" , {\"z\": 1, \"b\": 2} , null , \"null\" , [ 1 ] ] } } ",
      want: rules([]any{"error", json.RawMessage(`{"z": 1, "b": 2}`), nil, json.RawMessage(`"null"`), json.RawMessage("[ 1 ]")}),
    },
    {text: `{"rules":{"a": 2 }}`, want: rules(2.0)},
    {text: `{"rules":{"a":null}}`, want: rules(nil)},
    {text: `{"rules":{"a":[]}}`, want: rules([]any{})},
    {text: `{"rules": [ {"b": 1} ]}`, want: map[string]any{"rules": []any{map[string]any{"b": 1.0}}}},
    {text: `{"rules":null,"files":["*.ts"]}`, want: map[string]any{"rules": nil, "files": []any{"*.ts"}}},
    {text: ` [ 1 ] `, want: []any{1.0}},
    {text: `null`},
  } {
    got, err := decodeConfigJSON([]byte(row.text))
    if err != nil || !reflect.DeepEqual(got, row.want) {
      t.Errorf("%s: decoded %#v, %v, want %#v", row.text, got, err, row.want)
    }
  }
  for _, text := range []string{
    "", " ", "{", "1e999",
    `{"files":1e999}`, `{"rules":{"a":1e999}}`, `{"rules":{"a":[1e999]}}`,
  } {
    if got, err := decodeConfigJSON([]byte(text)); err == nil {
      t.Errorf("%q: decoded %#v, want an error", text, got)
    }
  }
}
