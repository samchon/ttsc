package linthost

import (
  "encoding/json"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTestingLibraryTestIDsFollowTheOptionsOfUpstream verifies
// `testing-library/consistent-data-testid` names the attribute it refused and
// reads `{fileName}` as the name of the file up to its first dot.
//
// Every message named `data-testid`, also when another attribute was configured,
// and the brackets of a route file were a class of characters in the pattern.
//
//  1. Refuse a value of the default attribute and of each of two configured ones.
//  2. Read `{fileName}` in an index file, a route file and an index file with a
//     second extension.
//  3. Compare the messages, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine decodes the options and runs the registered rule on parsed TSX. The complete messages are compared.
// @evidence contracts/testing.md#independent-expectations The documentation of eslint-plugin-testing-library gives the two options. The name of an index file and of a route file stands for itself, as in version 0.41.2. Each message states the authored attribute.
// @evidence contracts/testing.md#distinguishing-cases Each file name stands with an id that its pattern accepts and one that it refuses. An attribute that the options leave out stays silent.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or an installed library.
func TestTestingLibraryTestIDsFollowTheOptionsOfUpstream(t *testing.T) {
  refused := func(attribute string) string {
    return "`" + attribute + "` value does not match the configured pattern."
  }
  for _, row := range []struct {
    options, fileName, source string
    want                      []string
  }{
    {`{"testIdPattern":"^[a-z]+$"}`, "/virtual/main.tsx", `const a = <p data-testid="ab" />; const b = <p data-testid="A b" />;`, []string{refused("data-testid")}},
    {`{"testIdPattern":"^[a-z]+$","testIdAttribute":["data-e2e","testID"]}`, "/virtual/main.tsx", `const a = <p data-e2e="A" testID="B" data-testid="C" />;`, []string{refused("data-e2e"), refused("testID")}},

    {`{"testIdPattern":"^{fileName}__x$","testIdAttribute":["a","b"]}`, "/virtual/Button/index.tsx", `const a = <p a="index__x" b="Button__x" />;`, []string{refused("b")}},
    {`{"testIdPattern":"^{fileName}__x$","testIdAttribute":["a","b"]}`, "/virtual/Button/index.stories.tsx", `const a = <p a="index__x" b="index.stories__x" />;`, []string{refused("b")}},
    {`{"testIdPattern":"^{fileName}__x$","testIdAttribute":["a","b"]}`, "/virtual/Button/[id].tsx", `const a = <p a="[id]__x" b="i__x" />;`, []string{refused("b")}},
  } {
    engine, err := newRuleSnapshotEngine("testing-library/consistent-data-testid", json.RawMessage(row.options))
    if err != nil {
      t.Errorf("%s with %s: %v", row.fileName, row.options, err)
      continue
    }
    var got []string
    for _, finding := range engine.Run([]*shimast.SourceFile{parseTSXFile(t, row.fileName, row.source)}, nil) {
      got = append(got, finding.Message)
    }
    if !slices.Equal(got, row.want) {
      t.Errorf("%s with %s reports %q, want %q", row.fileName, row.options, got, row.want)
    }
  }
}
