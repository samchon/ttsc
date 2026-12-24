package linthost

import (
  "encoding/json"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestSourcePatternsLeaveNoEntryInTheConfigurationCache verifies a pattern that
// depends on a source or its file name is not kept with the configuration.
//
// The cache lives as long as the parsed configuration. In a resident host it
// would keep every version of a story filter and one pattern for each file.
//
//  1. Run each rule on two files, whose patterns differ.
//  2. Assert the findings, so that both patterns were read.
//  3. Compare the patterns that the cache of the engine holds.
//
// @evidence contracts/testing.md#behavioral-verification Engine.Run reads the patterns of two files, and the engine's own cache shows which of them it kept.
// @evidence contracts/testing.md#independent-expectations The configuration spells one pattern in the last row and none in the others; each file has one name that its own pattern decides.
// @evidence contracts/testing.md#distinguishing-cases A literal in the source and a pattern with the file name stand beside a pattern that the configuration spells whole, which must stay cached.
// @evidence contracts/testing.md#execution-ownership Two parsed texts for each row run in the lint Go process without a Program or a resident host.
func TestSourcePatternsLeaveNoEntryInTheConfigurationCache(t *testing.T) {
  for _, row := range []struct {
    rule, options string
    files         map[string]string
    cached        []string
  }{
    {"storybook/prefer-pascal-case", "", map[string]string{
      "/virtual/A.stories.tsx": "export default { includeStories: /^a/ }; export const abc = {}; export const bcd = {};",
      "/virtual/B.stories.tsx": "export default { includeStories: /^b/ }; export const abc = {}; export const bcd = {};",
    }, nil},
    {"testing-library/consistent-data-testid", `{"testIdPattern":"^{fileName}__[a-z]+$"}`, map[string]string{
      "/virtual/Button.tsx": `const a = <p data-testid="Button__a" />; const b = <p data-testid="Card__b" />;`,
      "/virtual/Card.tsx":   `const a = <p data-testid="Button__a" />; const b = <p data-testid="Card__b" />;`,
    }, nil},
    {"testing-library/consistent-data-testid", `{"testIdPattern":"^[a-z]+$"}`, map[string]string{
      "/virtual/Button.tsx": `const a = <p data-testid="a" />; const b = <p data-testid="B" />;`,
      "/virtual/Card.tsx":   `const a = <p data-testid="a" />; const b = <p data-testid="C" />;`,
    }, []string{"^[a-z]+$"}},
  } {
    engine, err := newRuleSnapshotEngine(row.rule, json.RawMessage(row.options))
    if err != nil {
      t.Fatal(err)
    }
    for fileName, source := range row.files {
      findings := engine.Run([]*shimast.SourceFile{parseTSXFile(t, fileName, source)}, nil)
      if len(findings) != 1 {
        t.Errorf("%s in %s gives %+v, want one finding", row.rule, fileName, findings)
      }
    }
    var cached []string
    engine.patterns.results.Range(func(pattern, _ any) bool {
      cached = append(cached, pattern.(string))
      return true
    })
    if !slices.Equal(cached, row.cached) {
      t.Errorf("%s with %q keeps %q, want %q", row.rule, row.options, cached, row.cached)
    }
  }
}
