package driver_test

import (
  "encoding/json"
  "reflect"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/lspserver"
)

// TestLSPDiagnosticKeepsEveryField Verifies a plugin's diagnostic reaches the
// editor with the fields it had, and no others.
//
// The proxy decodes each diagnostic and encodes it again. A field its type does
// not know disappears without a word, and one that is always written gives the
// editor an empty link, list or null to interpret.
//
//  1. Decode a diagnostic with every field of the protocol, and one with only
//     the required fields.
//  2. Encode both again.
//  3. Require the same JSON value.
//
// @evidence contracts/testing.md#behavioral-verification LSPDiagnostic decodes and encodes each authored document, and the whole values are compared.
// @evidence contracts/testing.md#independent-expectations The input is the expectation: a relay must not change it. The field list is the protocol's.
// @evidence contracts/testing.md#distinguishing-cases Every optional field is present once and absent once, with nested data of several types and a related location.
// @evidence contracts/testing.md#execution-ownership This Go unit converts literal JSON in process, without a plugin or an editor.
func TestLSPDiagnosticKeepsEveryField(t *testing.T) {
  for name, input := range map[string]string{
    "every field": `{
      "range": {"start": {"line": 1, "character": 0}, "end": {"line": 1, "character": 10}},
      "severity": 2,
      "code": "no-redeclare",
      "codeDescription": {"href": "https://ttsc.dev/docs/lint/rules/core"},
      "source": "@ttsc/lint",
      "message": "'x' is already defined.",
      "tags": [1, 2],
      "relatedInformation": [{
        "location": {"uri": "file:///a.ts", "range": {"start": {"line": 0, "character": 4}, "end": {"line": 0, "character": 5}}},
        "message": "'x' was first defined here."
      }],
      "data": {"ruleKey": "abc", "hasQuickFix": true, "sites": [1, null]}
    }`,
    "required fields": `{
      "range": {"start": {"line": 0, "character": 0}, "end": {"line": 0, "character": 4}},
      "message": "m"
    }`,
  } {
    t.Run(name, func(t *testing.T) {
      var diagnostic lspserver.LSPDiagnostic
      if err := json.Unmarshal([]byte(input), &diagnostic); err != nil {
        t.Fatal(err)
      }
      output, err := json.Marshal(diagnostic)
      if err != nil {
        t.Fatal(err)
      }
      var want, got any
      if err := json.Unmarshal([]byte(input), &want); err != nil {
        t.Fatal(err)
      }
      if err := json.Unmarshal(output, &got); err != nil {
        t.Fatal(err)
      }
      if !reflect.DeepEqual(got, want) {
        t.Fatalf("relayed %s", output)
      }
    })
  }
}
