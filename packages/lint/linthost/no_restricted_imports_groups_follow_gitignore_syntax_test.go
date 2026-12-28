package linthost

import (
  "encoding/json"
  "slices"
  "strings"
  "testing"
)

// TestNoRestrictedImportsGroupsFollowGitignoreSyntax verifies which specifiers
// each form of a gitignore line restricts.
//
// A line that Git calls invalid matches nothing. A trailing backslash and a
// bracket that never closes once matched their own text.
//
//  1. Give one group per form: comments, escapes, trailing spaces, folders,
//     wildcards and character classes.
//  2. Import specifiers that the form names, and near ones that it does not.
//  3. Require exactly the named specifiers.
//
// @evidence contracts/testing.md#behavioral-verification The registered rule runs over parsed imports with each group, and the reported specifiers are compared.
// @evidence contracts/testing.md#independent-expectations The syntax that Git documents for gitignore decides each row. Only a caret in a class follows the ignore package of ESLint, which reads it literally.
// @evidence contracts/testing.md#distinguishing-cases Every form stands beside a specifier it must leave alone, and invalid lines beside their own text.
// @evidence contracts/testing.md#execution-ownership runNoRestrictedImports loads one source per row in the lint Go process.
func TestNoRestrictedImportsGroupsFollowGitignoreSyntax(t *testing.T) {
  for _, row := range []struct {
    group   []string
    sources []string
    want    []string
  }{
    {[]string{"", "#a", "!", "/"}, []string{"#a", "a", "!"}, nil},
    {[]string{`\#a`}, []string{"#a", "a"}, []string{"#a"}},
    {[]string{`\!a`}, []string{"!a", "a"}, []string{"!a"}},
    {[]string{"a  "}, []string{"a", "a  "}, []string{"a"}},
    {[]string{`a\ `}, []string{"a", "a "}, []string{"a "}},
    {[]string{`a\*`}, []string{"a*", "ab"}, []string{"a*"}},
    {[]string{`a\\`}, []string{`a\`, "a"}, []string{`a\`}},
    {[]string{`c\`}, []string{`c\`, "c"}, nil},
    {[]string{`c\/`}, []string{`c\/d`, "c/d"}, nil},
    {[]string{"a/"}, []string{"a", "a/b"}, []string{"a/b"}},
    {[]string{"a?c"}, []string{"abc", "a/c", "ac"}, []string{"abc"}},
    {[]string{"a/**/b"}, []string{"a/b", "a/x/b", "a/x/y/b", "a/xb"}, []string{"a/b", "a/x/b", "a/x/y/b"}},
    {[]string{"[ab]c"}, []string{"ac", "bc", "cc"}, []string{"ac", "bc"}},
    {[]string{"[!a]c"}, []string{"ac", "bc"}, []string{"bc"}},
    {[]string{"[^a]c"}, []string{"ac", "^c", "bc"}, []string{"ac", "^c"}},
    {[]string{"a[b"}, []string{"a[b", "ab"}, nil},
  } {
    var source strings.Builder
    for _, specifier := range row.sources {
      source.WriteString("import " + strconvQuote(specifier) + ";\n")
    }
    var want []string
    for _, specifier := range row.want {
      want = append(want, strconvQuote(specifier))
    }
    options, err := json.Marshal(map[string]any{"patterns": []any{map[string]any{"group": row.group}}})
    if err != nil {
      t.Fatal(err)
    }
    if got := noRestrictedImportsTargets(runNoRestrictedImports(t, source.String(), options)); !slices.Equal(got, want) {
      group, _ := json.Marshal(row.group)
      t.Errorf("%s restricts %q, want %q", group, got, want)
    }
  }
}
