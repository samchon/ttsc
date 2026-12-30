package linthost

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestEachNameHelperAcceptsItsPlacesOfAName verifies in which places each helper
// takes an identifier for the kind of name that it looks for.
//
// Rules ask five helpers whether a name is a read of a value, a type or no
// reference at all. They answer for different questions, so one of them must not
// replace another before the places on which they differ are known.
//
//  1. Parse one text per place, in which the name `x` or `X` stands once.
//  2. Ask every helper about that name and compare the ones that accept it.
//
// Letters name the helpers: V isValueReference, N namesValue,
// B isBindingReference, F isEvaluatedIdentifier and T namesType.
//
// V accepts the reads and writes of a value alone, N also the types that name a
// value, and T the names of types that a scope resolves. The other two are
// written to be safe: each names the places that it leaves out and takes any other
// one for a read. So F accepts places that hold none, as a label or the tag of an
// element of the host.
//
// @evidence contracts/testing.md#behavioral-verification The parser of TypeScript-Go makes the identifier, and the helpers that the rules call answer for it.
// @evidence contracts/testing.md#independent-expectations ECMAScript and TypeScript decide the role of each place, which settles V, N and T, and for B which name a scope resolves. For F it settles that no read of a value is missing. The places that F accepts beyond that record its answers of today, not a rule of the language, and a change of one is no defect by itself.
// @evidence contracts/testing.md#distinguishing-cases Neighboring rows move the name between the key and the value, the declaration and the read, or the type and the value of one construct.
// @evidence contracts/testing.md#execution-ownership Each row parses one short text in the lint Go process without a Program.
func TestEachNameHelperAcceptsItsPlacesOfAName(t *testing.T) {
  readers := []struct {
    letter  string
    accepts func(*shimast.Node) bool
  }{
    {"V", isValueReference},
    {"N", namesValue},
    {"B", isBindingReference},
    {"F", isEvaluatedIdentifier},
    {"T", namesType},
  }
  for _, row := range []struct{ source, want string }{
    // Reads and writes of a value.
    {"x;", "VNBF"},
    {"x.a;", "VNBF"},
    {"({ a: x });", "VNBF"},
    {"({ x });", "VNBF"},
    {"({ [x]: 1 });", "VNBF"},
    {"let { a = x } = b;", "VNBF"},
    {"x = 1;", "VNBF"},
    {"[x] = a;", "VNB"},
    {"class A extends x {}", "VNBF"},
    {"export default x;", "VNBF"},
    {"<X />;", "VNBF"},
    {"<a b={x} />;", "VNBF"},

    // Names of members, keys and labels.
    {"a.x;", ""},
    {"({ x: 1 });", ""},
    {"({ x() {} });", ""},
    {"class A { x = 1; }", ""},
    {"enum A { x }", ""},
    {"let { x: a } = b;", ""},
    {"<a x={1} />;", ""},
    {"<a x:b={1} />;", "F"},
    {"<x />;", "F"},
    {"<x:b />;", "F"},
    {"x: for (;;) {}", "F"},
    {"for (;;) break x;", "F"},
    {"let a: [x: B];", "F"},

    // Declared names.
    {"let x;", ""},
    {"let { x } = a;", "F"},
    {"function f(x) {}", ""},
    {"function x() {}", ""},
    {"namespace x {}", ""},
    {"type x = 1;", "F"},
    {"import x from 'a';", ""},
    {"import { x } from 'a';", ""},
    {"import { x as a } from 'a';", ""},

    // Types and namespaces.
    {"let a: x;", "BFT"},
    {"let a: x.B;", "BFT"},
    {"let a: B.x;", "F"},
    {"let a: typeof x;", "NBFT"},
    {"let a: typeof x.b;", "NBFT"},
    {"let a: typeof b.x;", "F"},
    {"let a: import('b').x;", "F"},
    {"let a: import('b').x.y;", "F"},
    {"class A implements x {}", "BFT"},
    {"class A implements x.B {}", "BFT"},
    {"interface A extends x {}", "BFT"},
    {"type A = { [x]: 1 };", "VNBFT"},
    {"function f(a): x is B {}", "NBF"},

    // Names that are handed on.
    {"import a = x.b;", "BF"},
    {"export { x };", "BF"},
    {"export { x } from 'a';", "F"},
    {"export { a as x };", "F"},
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
