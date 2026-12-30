package linthost

import (
  "reflect"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestStorybookStoryFiltersSurviveAnUnterminatedPattern verifies the rules that
// read `includeStories` and `excludeStories` finish while the author still types
// a regular expression there.
//
// They once looked for the last `/`, found the first one and panicked, so an
// editor showed the crash of the rule as a finding.
//
//  1. Check a file whose filter is an open expression with both rules.
//  2. Require silence, because nobody knows which exports are stories.
//  3. Close the expression and require the reports that follow from it.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs both registered rules on parsed text and returns their findings, among which a crash would stand.
// @evidence contracts/testing.md#independent-expectations Storybook documents that `excludeStories` takes exports out of the stories, which decides the reports for a closed expression.
// @evidence contracts/testing.md#distinguishing-cases A bare `/`, an open pattern and one with an escaped `/` stand beside closed patterns that match all, one or no export.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Storybook installation.
func TestStorybookStoryFiltersSurviveAnUnterminatedPattern(t *testing.T) {
  const stories = "export const one = {};\n"
  for _, row := range []struct {
    meta            string
    pascal, exports []string
  }{
    {"export default { excludeStories: /\n", nil, nil},
    {"export default { excludeStories: /one\n", nil, nil},
    {"export default { includeStories: ['one', /two\n", nil, nil},
    {"export default { excludeStories: /on\\/e\n", nil, nil},
    {"export default { excludeStories: /two/ };\n", []string{"one"}, nil},
    {"export default { excludeStories: /ONE/i };\n", nil, []string{"export const one = {};"}},
    {"export default { includeStories: /two/ };\n", nil, []string{"export const one = {};"}},
  } {
    source := stories + row.meta
    for rule, want := range map[string][]string{
      "storybook/prefer-pascal-case": row.pascal,
      "storybook/story-exports":      row.exports,
    } {
      engine, err := newRuleSnapshotEngine(rule, nil)
      if err != nil {
        t.Fatal(err)
      }
      var got []string
      for _, finding := range engine.Run([]*shimast.SourceFile{parseTSFile(t, "/virtual/A.stories.ts", source)}, nil) {
        got = append(got, source[finding.Pos:finding.End])
      }
      if !reflect.DeepEqual(got, want) {
        t.Errorf("%s on %q gives %q, want %q", rule, row.meta, got, want)
      }
    }
  }
}
