package linthost

import (
  "encoding/json"
  "slices"
  "testing"
)

// TestNoRestrictedImportsMessagesNameTheControlThatRestricts verifies the
// message of each control that can restrict an import.
//
// A namespace import takes every name, so its message must say which names or
// which expression make it invalid.
//
//  1. Give one control per row, on a path or on a pattern.
//  2. Import a namespace, or the module itself where no name is controlled.
//  3. Compare the whole messages.
//
// @evidence contracts/testing.md#behavioral-verification The registered rule runs over parsed imports with each control, and the whole messages are compared.
// @evidence contracts/testing.md#independent-expectations The messages are the documented texts of the ESLint rule, authored as literals.
// @evidence contracts/testing.md#distinguishing-cases Paths stand beside patterns, one name beside three, names beside expressions, and a type import that is allowed beside a value import that is not.
// @evidence contracts/testing.md#execution-ownership runNoRestrictedImports loads one source per row in the lint Go process.
func TestNoRestrictedImportsMessagesNameTheControlThatRestricts(t *testing.T) {
  const namespace = `import * as all from "pkg";`
  for _, row := range []struct {
    options string
    source  string
    want    string
  }{
    {`{"name":"pkg"}`, `import "pkg";`, "'pkg' import is restricted from being used."},
    {`{"name":"pkg","importNames":["a","b","c"]}`, namespace, "* import is invalid because 'a', 'b', and 'c' from 'pkg' are restricted."},
    {`{"name":"pkg","allowImportNames":["a"]}`, namespace, "* import is invalid because only 'a' from 'pkg' is allowed."},
    {`{"patterns":[{"regex":"pkg","importNames":["a"]}]}`, namespace, "* import is invalid because 'a' from 'pkg' is restricted from being used by a pattern."},
    {`{"patterns":[{"regex":"pkg","importNamePattern":"^a"}]}`, namespace, "* import is invalid because import name matching '^a' pattern from 'pkg' is restricted from being used."},
    {`{"patterns":[{"regex":"pkg","allowImportNamePattern":"^a"}]}`, namespace, "* import is invalid because only imports that match the pattern '^a' from 'pkg' are allowed."},
    {`{"patterns":[{"regex":"pkg","allowTypeImports":true}]}`, "import type { A } from \"pkg/type\";\nimport \"pkg/value\";", "'pkg/value' import is restricted from being used by a pattern."},
  } {
    var messages []string
    for _, finding := range runNoRestrictedImports(t, row.source, json.RawMessage(row.options)) {
      messages = append(messages, finding.message)
    }
    if !slices.Equal(messages, []string{row.want}) {
      t.Errorf("%s reports %q, want %q", row.options, messages, row.want)
    }
  }
}
