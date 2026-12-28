package linthost

import (
  "fmt"
  "strings"
  "testing"
)

// TestPolyfillDatasetRefusesABrokenArtifact verifies that a damaged dataset is
// named instead of answering that every feature is there.
//
//  1. Decode an artifact of broken JSON and one without any section.
//  2. Require a panic that names the artifact. A small whole one decodes.
//
// @evidence contracts/testing.md#behavioral-verification The decoder of the embedded artifact reads authored bytes.
// @evidence contracts/testing.md#independent-expectations The query engine and the feature table cannot answer without modules, browsers and versions of Node.js.
// @evidence contracts/testing.md#distinguishing-cases Broken JSON, each absent section and a whole artifact.
// @evidence contracts/testing.md#execution-ownership Bytes in memory. The embedded artifact stays untouched.
func TestPolyfillDatasetRefusesABrokenArtifact(t *testing.T) {
  for text, want := range map[string]string{
    `{`: "corrupted",
    `{"agents":[{}],"nodeVersions":["1.0.0"]}`:                           "missing",
    `{"modules":["es.array.at"],"nodeVersions":["1.0.0"]}`:               "missing",
    `{"modules":["es.array.at"],"agents":[{}]}`:                          "missing",
    `{"modules":["es.array.at"],"agents":[{}],"nodeVersions":["1.0.0"]}`: "",
  } {
    got := func() (failure string) {
      defer func() {
        if recovered := recover(); recovered != nil {
          failure = fmt.Sprint(recovered)
        }
      }()
      decodePolyfillData([]byte(text))
      return ""
    }()
    if (got == "") != (want == "") || !strings.Contains(got, want) || want != "" && !strings.Contains(got, "polyfill_data_gen.json") {
      t.Errorf("%s fails with %q, want %q", text, got, want)
    }
  }
}
