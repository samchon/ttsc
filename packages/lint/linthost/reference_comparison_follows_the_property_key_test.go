package linthost

import "testing"

// TestReferenceComparisonFollowsThePropertyKey verifies which two expressions
// name one value however often they are evaluated.
//
// Rules drop or merge one of two such expressions, so a pair that is wrongly
// equal changes what a program does.
//
//  1. Parse each pair as the arguments of a call and compare them.
//  2. Swap them, and require the same answer.
//  3. Ask whether a member chain is the one that a rule looks for.
//
// @evidence contracts/testing.md#behavioral-verification The comparison reads parsed expressions.
// @evidence contracts/testing.md#independent-expectations ECMAScript converts a key to a text: 1, 1n, +1 and "1" name one property and -0 names "0", while +1n throws. A call may answer differently each time.
// @evidence contracts/testing.md#distinguishing-cases Each spelling of a key stands beside another key, a member beside its optional and its private form, and a number beside the bigint and the text of the same digits.
// @evidence contracts/testing.md#execution-ownership Every row parses one text in the lint Go process without a Program.
func TestReferenceComparisonFollowsThePropertyKey(t *testing.T) {
  for _, row := range []struct {
    left, right string
    want        bool
  }{
    {"a", "(a as B)!", true},
    {"a", "b", false},
    {"this", "this", true},
    {"this", "a", false},
    {"a.b", `a["b"]`, true},
    {"a.b", "(<C>a).b", true},
    {"a.b", "a?.b", false},
    {"a.b", "c.b", false},
    {"a.b", "a", false},
    {"a.b", "a.#b", false},
    {"a.#b", "a.#b", true},
    {"a[b]", "a[b]", true},
    {"a[b]", "a.b", false},
    {"f().b", "f().b", false},
    {"a[f()]", "a[f()]", false},

    {"a[1]", `a["1"]`, true},
    {"a[1]", "a[1n]", true},
    {"a[1]", "a[+1]", true},
    {"a[1]", "a[+1n]", false},
    {"a[1]", "a[-1]", false},
    {"a[-1n]", `a["-1"]`, true},
    {"a[0]", "a[-0]", true},
    {"a[-b]", "a[-b]", false},
    {`a[-"1"]`, "a[-1]", false},
    {"a[~1]", "a[~1]", false},
    {"a[null]", "a.null", true},

    {"1", "1n", false},
    {"1", `"1"`, false},
    {`"1"`, "`1`", true},
    {"true", "true", true},
    {"true", "false", false},
    {"null", "null", true},
    {"-1", "-1", false},
  } {
    arguments := parseTS(t, "f("+row.left+", "+row.right+");").Statements.Nodes[0].Expression().AsCallExpression().Arguments.Nodes
    if got := sameReferenceExpression(arguments[0], arguments[1]); got != row.want {
      t.Errorf("%s and %s are the same = %t, want %t", row.left, row.right, got, row.want)
    }
    if got := sameReferenceExpression(arguments[1], arguments[0]); got != row.want {
      t.Errorf("%s and %s are the same = %t, want %t", row.right, row.left, got, row.want)
    }
  }

  for source, want := range map[string]bool{
    "process.cwd": true, "process.env.cwd": false, "process.exit": false, "other.cwd": false, "f().cwd": false, "cwd": false, `process["cwd"]`: false,
    "(process).cwd": true, "((process).cwd)": true, "(process as A).cwd": false,
  } {
    if got := isMatchingPropertyAccess(parseTS(t, source).Statements.Nodes[0].Expression(), "process", "cwd"); got != want {
      t.Errorf("%s reads process.cwd = %t, want %t", source, got, want)
    }
  }
}
