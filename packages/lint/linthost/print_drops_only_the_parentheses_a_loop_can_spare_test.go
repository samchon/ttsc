package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestPrintDropsOnlyTheParenthesesALoopCanSpare verifies that a chain or a
// conditional loses its parentheses except where a bare `in` would then stand in
// front of the first `;` of a `for` head.
//
// The search for the `in` ended at an arrow function, an assignment, a `yield`
// and a cast, so a long loop head lost the parentheses it needs and no longer
// parsed. Outside of a loop head it kept parentheses that Prettier drops.
//
//  1. Parse an expression in parentheses, in the head of a loop and elsewhere.
//  2. Ask what the printer lays out in place of the outermost parentheses.
//  3. Require the parentheses themselves, or what they hold.
//
// @evidence contracts/testing.md#behavioral-verification withoutParens, which every layout asks, decides over parsed sources.
// @evidence contracts/testing.md#independent-expectations ECMA-262 parses the first part of a `for` head without `in` outside of brackets, and each row follows from that grammar.
// @evidence contracts/testing.md#distinguishing-cases Each expression that can hold a bare `in` meets one that holds it in brackets, and the same text stands in the other parts of a head and outside of a loop.
// @evidence contracts/testing.md#execution-ownership Virtual sources and a direct call need no Program or process.
func TestPrintDropsOnlyTheParenthesesALoopCanSpare(t *testing.T) {
  for _, row := range []struct {
    source string
    keeps  bool
  }{
    {source: "for (x = (key in box); ; ) {}", keeps: true},
    {source: "for (x = (one && key in box); ; ) {}", keeps: true},
    {source: "for (x = (flag ? one : key in box); ; ) {}", keeps: true},
    {source: "for (x = (flag ? one : (y) => key in box); ; ) {}", keeps: true},
    {source: "for (x = (flag ? one : (y = key in box)); ; ) {}"},
    {source: "for (x = (flag ? one : y = key in box); ; ) {}", keeps: true},
    {source: "for (x = (flag ? one : key in box as T); ; ) {}", keeps: true},
    {source: "for (x = (flag ? one : key in box satisfies T); ; ) {}", keeps: true},
    {source: "function* g() { for (x = (flag ? one : yield key in box); ; ) {} }", keeps: true},
    {source: "function* g() { for (x = (flag ? one : yield); ; ) {} }"},
    {source: "for (let f = () => { return (key in box); }; ; ) {}", keeps: true},

    {source: "for (x = (flag ? one : run(key in box)); ; ) {}"},
    {source: "for (x = (flag ? one : [key in box]); ; ) {}"},
    {source: "for (x = (flag ? one : (y) => { return key in box; }); ; ) {}"},
    {source: "for (x = (one && two); ; ) {}"},
    {source: "for (; (key in box); ) {}"},
    {source: "for (; ; x = (key in box)) {}"},
    {source: "for (; ; ) x = (key in box);"},
    {source: "x = (flag ? one : (y) => key in box);"},
  } {
    file := parseTS(t, row.source)
    var parens *shimast.Node
    walkDescendants(file.AsNode(), func(node *shimast.Node) {
      if parens == nil && node.Kind == shimast.KindParenthesizedExpression {
        parens = node
      }
    })
    if got := withoutParens(row.source, parens); (got == parens) != row.keeps {
      t.Errorf("%s: %q stands for the parentheses, want keeps=%t", row.source, nodeText(file, got), row.keeps)
    }
  }
}
