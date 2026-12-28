package linthost

import (
  "slices"
  "strings"
  "testing"
)

// TestFormsOfAMemberAreReadAlikeInARuleFamily verifies which spellings of one
// member access each family of rules recognizes.
//
// Eight spellings read the same member, and several helpers take them apart. A
// family that changes its helper gains or loses a spelling, which no unit of one
// rule shows.
//
//  1. Write one member in all eight forms and run one rule of each family on it.
//  2. Require a finding for exactly the forms that the family reads.
//
// @evidence contracts/testing.md#behavioral-verification The engine runs the registered rule of each family on parsed source, and the forms with a finding are compared.
// @evidence contracts/testing.md#independent-expectations Each list is authored from the matching of the upstream rule: unicorn, security, react and storybook compare a name behind a dot, a test runner and a core rule also a key in brackets.
// @evidence contracts/testing.md#distinguishing-cases The forms of one row differ in nothing but the spelling of the member, and a form that a list leaves out must stay silent.
// @evidence contracts/testing.md#execution-ownership Every form parses one short text in the lint Go process without a Program.
func TestFormsOfAMemberAreReadAlikeInARuleFamily(t *testing.T) {
  forms := []struct{ name, source string }{
    {"dot", "O.N"},
    {"optional", "O?.N"},
    {"text", "O['N']"},
    {"template", "O[`N`]"},
    {"object in parentheses", "(O).N"},
    {"member in parentheses", "(O.N)"},
    {"cast object", "(O as any).N"},
    {"non-null object", "O!.N"},
  }
  for _, row := range []struct {
    rule, object, name string
    // before and after stand around the member.
    before, after string
    reads         []string
  }{
    {
      "prefer-object-spread", "Object", "assign", "", "({}, a);",
      []string{"dot", "optional", "text", "template", "object in parentheses", "member in parentheses"},
    },
    {
      "jest/no-focused-tests", "test", "only", "", "('a', () => {});",
      []string{"dot", "optional", "text", "template", "object in parentheses", "member in parentheses", "cast object", "non-null object"},
    },
    // The object is not looked at, so any spelling of it will do.
    {
      "security/detect-buffer-noassert", "a", "readUInt8", "", "(0, true);",
      []string{"dot", "optional", "object in parentheses", "member in parentheses", "cast object", "non-null object"},
    },
    {
      "storybook/await-interactions", "a", "findByText", "", "('b');",
      []string{"dot", "optional", "object in parentheses", "member in parentheses", "cast object", "non-null object"},
    },
    {
      "react/use-memo", "React", "useMemo", "function C() { ", "(() => { f(); }, []); }",
      []string{"dot", "optional", "object in parentheses", "member in parentheses", "cast object", "non-null object"},
    },
    {
      "unicorn/prefer-structured-clone", "lodash", "cloneDeep", "", "(a);",
      []string{"dot", "optional", "object in parentheses", "member in parentheses"},
    },
    // These two match whole texts, so they miss parentheses that change nothing.
    {"functional/no-promise-reject", "Promise", "reject", "", "(a);", []string{"dot", "optional"}},
    {
      "storybook/await-interactions", "userEvent", "click", "", "(a);",
      []string{"dot", "optional", "member in parentheses"},
    },
  } {
    replacer := strings.NewReplacer("O", row.object, "N", row.name)
    for _, form := range forms {
      source := row.before + replacer.Replace(form.source) + row.after
      _, _, findings := runRuleFindingsSnapshotFile(t, row.rule, "main.ts", source, nil)
      want := 0
      if slices.Contains(row.reads, form.name) {
        want = 1
      }
      if len(findings) != want {
        t.Errorf("%s has %d findings on %q, want %d", row.rule, len(findings), source, want)
      }
    }
  }
}
