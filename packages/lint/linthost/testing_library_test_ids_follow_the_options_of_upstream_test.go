package linthost

import (
  "encoding/json"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestTestingLibraryTestIDsFollowTheOptionsOfUpstream verifies
// `testing-library/consistent-data-testid` names what it refused, reads
// `{fileName}` as its plugin does, and reports the configured message.
//
// Every message named `data-testid`, also when another attribute was configured.
// An index file had to carry ids of the name `index`, and the brackets of a
// route file had to stand in its ids.
//
//  1. Refuse a value of the default attribute, of each of two configured ones,
//     and with a message of the configuration.
//  2. Read `{fileName}` in an index file, a route file and an index file with a
//     second extension.
//  3. Compare the messages, in order.
//
// @evidence contracts/testing.md#behavioral-verification The engine decodes the options and runs the registered rule on parsed TSX. The complete messages are compared.
// @evidence contracts/testing.md#independent-expectations The documentation of eslint-plugin-testing-library gives the folder for an index file, nothing for square brackets, and the three options. Each message states the authored attribute and value.
// @evidence contracts/testing.md#distinguishing-cases Each file name stands with an id that its pattern accepts and one that it refuses. An attribute that the options leave out stays silent.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program or an installed library.
func TestTestingLibraryTestIDsFollowTheOptionsOfUpstream(t *testing.T) {
  for _, row := range []struct {
    options, fileName, source string
    want                      []string
  }{
    {`{"testIdPattern":"^[a-z]+$"}`, "/virtual/main.tsx", `const a = <p data-testid="ab" />; const b = <p data-testid="A b" />;`, []string{"`data-testid` value \"A b\" does not match `^[a-z]+$`."}},
    {`{"testIdPattern":"^[a-z]+$","testIdAttribute":["data-e2e","testID"]}`, "/virtual/main.tsx", `const a = <p data-e2e="A" testID="B" data-testid="C" />;`, []string{
      "`data-e2e` value \"A\" does not match `^[a-z]+$`.",
      "`testID` value \"B\" does not match `^[a-z]+$`.",
    }},
    {`{"testIdPattern":"^[a-z]+$","customMessage":"Use small letters."}`, "/virtual/main.tsx", `const a = <p data-testid="A" />;`, []string{"Use small letters."}},

    {`{"testIdPattern":"^{fileName}__x$"}`, "/virtual/Button/index.tsx", `const a = <p data-testid="Button__x" />; const b = <p data-testid="index__x" />;`, []string{"`data-testid` value \"index__x\" does not match `^Button__x$`."}},
    {`{"testIdPattern":"^{fileName}__x$"}`, "/virtual/Button/index.stories.tsx", `const a = <p data-testid="Button__x" />; const b = <p data-testid="index__x" />;`, []string{"`data-testid` value \"index__x\" does not match `^Button__x$`."}},
    {`{"testIdPattern":"^{fileName}__x$"}`, "/virtual/Button/[id].tsx", `const a = <p data-testid="__x" />; const b = <p data-testid="[id]__x" />;`, []string{"`data-testid` value \"[id]__x\" does not match `^__x$`."}},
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
