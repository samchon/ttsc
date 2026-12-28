package linthost

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestEachNameHelperAcceptsItsPlacesOfAName verifies in which places each helper
// takes an identifier for the kind of name that it looks for.
//
// Rules ask seven helpers whether a name is a read of a value, a type or no
// reference at all. They answer for different questions, so one of them must not
// replace another before the places on which they differ are known.
//
//  1. Parse one text per place, in which the name `x` or `X` stands once.
//  2. Ask every helper about that name and compare the ones that accept it.
//
// Letters name the helpers: V isValueReference, N namesValue,
// W isValueReferenceIdentifier, R unicornPreventAbbreviationsIsNameReference,
// B isBindingReference, F isEvaluatedIdentifier and T namesType.
//
// V accepts the reads and writes of a value alone, N also the types that name a
// value, and T the names of types that a scope resolves. The other four are
// written to be safe: each names the places that it leaves out and takes any other
// one for a read. So they accept places that hold none, as W does with a declared
// name or a JSX attribute.
//
// @evidence contracts/testing.md#behavioral-verification The parser of TypeScript-Go makes the identifier, and the helpers that the rules call answer for it.
// @evidence contracts/testing.md#independent-expectations ECMAScript and TypeScript decide the role of each place, which settles V, N and T. For the other four it settles that no read of a value is missing. The places that they accept beyond that record their answers of today, not a rule of the language, and a change of one is no defect by itself.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows move the name between the key and the value, the declaration and the read, or the type and the value of one construct.
// @evidence contracts/testing.md#execution-ownership Each row parses one short text in the lint Go process without a Program.
func TestEachNameHelperAcceptsItsPlacesOfAName(t *testing.T) {
  readers := []struct {
    letter  string
    accepts func(*shimast.Node) bool
  }{
    {"V", isValueReference},
    {"N", namesValue},
    {"W", isValueReferenceIdentifier},
    {"R", unicornPreventAbbreviationsIsNameReference},
    {"B", isBindingReference},
    {"F", isEvaluatedIdentifier},
    {"T", namesType},
  }
  for _, row := range []struct{ source, want string }{
    // Reads and writes of a value.
    {"x;", "VNWRBF"},
    {"x.a;", "VNWRBF"},
    {"({ a: x });", "VNWRBF"},
    {"({ x });", "VNWRBF"},
    {"({ [x]: 1 });", "VNWRBF"},
    {"let { a = x } = b;", "VNWRBF"},
    {"x = 1;", "VNWRBF"},
    {"[x] = a;", "VNWRB"},
    {"class A extends x {}", "VNWRBF"},
    {"export default x;", "VNWRBF"},
    {"<X />;", "VNWRBF"},
    {"<a b={x} />;", "VNWRBF"},

    // Names of members, keys and labels.
    {"a.x;", ""},
    {"({ x: 1 });", ""},
    {"({ x() {} });", "W"},
    {"class A { x = 1; }", "W"},
    {"enum A { x }", "W"},
    {"let { x: a } = b;", "W"},
    {"<a x={1} />;", "W"},
    {"<x />;", "BF"},
    {"x: for (;;) {}", "F"},
    {"for (;;) break x;", "F"},
    {"let a: [x: B];", "WF"},

    // Declared names.
    {"let x;", "WR"},
    {"let { x } = a;", "WRF"},
    {"function f(x) {}", "WR"},
    {"function x() {}", "WR"},
    {"namespace x {}", "WR"},
    {"type x = 1;", "WRF"},
    {"import x from 'a';", "WR"},
    {"import { x } from 'a';", "WR"},
    {"import { x as a } from 'a';", "W"},

    // Types and namespaces.
    {"let a: x;", "RBFT"},
    {"let a: x.B;", "WRBFT"},
    {"let a: B.x;", "F"},
    {"let a: typeof x;", "NWRBFT"},
    {"let a: typeof x.b;", "NWRBFT"},
    {"let a: typeof b.x;", "F"},
    {"class A implements x {}", "RBFT"},
    {"class A implements x.B {}", "WRBFT"},
    {"interface A extends x {}", "RBFT"},
    {"type A = { [x]: 1 };", "VNWRBFT"},
    {"function f(a): x is B {}", "NWRBF"},

    // Names that are handed on.
    {"import a = x.b;", "WRBF"},
    {"export { x };", "WRBF"},
    {"export { x } from 'a';", "WF"},
    {"export { a as x };", "WF"},
  } {
    var name *shimast.Node
    walkDescendants(parseTSXFile(t, "/virtual/test.tsx", row.source).AsNode(), func(node *shimast.Node) {
      if strings.EqualFold(identifierText(node), "x") {
        name = node
      }
    })
    if name == nil {
      t.Errorf("%q holds no name x", row.source)
      continue
    }
    got := ""
    for _, reader := range readers {
      if reader.accepts(name) {
        got += reader.letter
      }
    }
    if got != row.want {
      t.Errorf("the name in %q is read by %q, want %q", row.source, got, row.want)
    }
  }
}
