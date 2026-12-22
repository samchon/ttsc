package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// TestNoMisusedPromisesAsksNoTypeThatTheSyntaxSettles verifies the rule asks the
// checker nothing about a value whose syntax makes neither a function nor an
// object with a `then`.
//
// The checker follows the flow of an expression again for each question. The rule
// asked for the type of every argument, condition, property and returned value,
// which made it over half of the time of all rules (#2745).
//
//  1. Check statements of literals, comparisons and arithmetic with a checker
//     that cannot answer and require that no check fails.
//  2. Check a name as an argument and as a condition and require a failure,
//     because only its type tells what it holds.
//
// @evidence contracts/testing.md#behavioral-verification The registered rule visits the nodes it subscribes to, and each check either ends or fails on the empty checker.
// @evidence contracts/testing.md#independent-expectations ECMAScript fixes the kind of value that literals, comparisons and arithmetic give.
// @evidence contracts/testing.md#distinguishing-cases The two names show that the empty checker fails when it is asked, so silence means no question.
// @evidence contracts/testing.md#execution-ownership Virtual files and direct rule calls need no Program or process. The cases of the rule run it over a real checker.
func TestNoMisusedPromisesAsksNoTypeThatTheSyntaxSettles(t *testing.T) {
  runBesideOthers(t)
  rule := LookupRule("typescript/no-misused-promises")
  asksChecker := func(source string) bool {
    file := parseTSFile(t, "/virtual/settled.ts", source)
    ctx := &Context{
      File:     file,
      Checker:  new(shimchecker.Checker),
      Severity: SeverityError,
      rule:     rule,
      collect:  func(*Finding) {},
      fileMemo: &fileMemo{},
    }
    asked := false
    forEachFileNodeOf(ctx, rule.Visits(), func(node *shimast.Node) {
      asked = runRuleCheck(rule, ctx, node, ctx.collect) || asked
    })
    return asked
  }

  for _, source := range []string{
    "f(1, 'a', `b${c}`, {}, [e], /f/, g === h, i + j, typeof k, (null));\n",
    "if (a < b) c();\nwhile (d in e) {}\n(g instanceof H) ? 1 : 2;\n",
    "const a = { b: 1, c: {}, d: e * f };\nfunction g() { return [h]; }\n",
  } {
    if asksChecker(source) {
      t.Errorf("%q asks the checker", source)
    }
  }
  for _, source := range []string{"f(value);\n", "if (value) {}\n"} {
    if !asksChecker(source) {
      t.Errorf("%q does not ask the checker", source)
    }
  }
}
