package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestPrintCallsAndConstructions verifies the printed text of calls and `new`
// expressions.
//
//  1. Print a wide call under each trailing comma mode.
//  2. Print calls with an optional token, type arguments and no arguments.
//
// @evidence contracts/testing.md#behavioral-verification PrintNode prints parsed expressions, and each whole text is compared.
// @evidence contracts/testing.md#independent-expectations The printed texts are authored by hand.
// @evidence contracts/testing.md#distinguishing-cases Only "all" puts a comma behind the last argument, and `new Foo` keeps its missing parentheses.
// @evidence contracts/testing.md#execution-ownership The sources are parsed in this process, without a disk, checker or child process.
func TestPrintCallsAndConstructions(t *testing.T) {
  const wide = "process(aaaaaaaaa, bbbbbbbbb, ccccccccc)"
  call, construct := shimast.KindCallExpression, shimast.KindNewExpression
  for _, c := range []struct {
    source string
    kind   shimast.Kind
    comma  string
    width  int
    want   string
  }{
    {source: wide, kind: call, width: 20, comma: "all", want: "process(\n  aaaaaaaaa,\n  bbbbbbbbb,\n  ccccccccc,\n)"},
    {source: wide, kind: call, width: 20, comma: "es5", want: "process(\n  aaaaaaaaa,\n  bbbbbbbbb,\n  ccccccccc\n)"},
    {source: wide, kind: call, width: 20, comma: "none", want: "process(\n  aaaaaaaaa,\n  bbbbbbbbb,\n  ccccccccc\n)"},
    {source: "foo?.(x)", kind: call, want: "foo?.(x)"},
    {source: "foo<A, B>(x)", kind: call, want: "foo<A, B>(x)"},
    {source: "foo()", kind: call, want: "foo()"},
    {source: "new Foo<A, B>(x)", kind: construct, want: "new Foo<A, B>(x)"},
    {source: "new Foo", kind: construct, want: "new Foo"},
  } {
    file := parseTS(t, c.source+";\n")
    options := DefaultPrintOptions()
    if c.width != 0 {
      options.PrintWidth, options.TrailingComma = c.width, c.comma
    }
    doc, covered := PrintNode(NewPrintContext(file, options), firstNodeOfKind(t, file, c.kind))
    if got := Print(doc, options); !covered || got != c.want {
      t.Errorf("%s with %q: want %q, got %q and %v", c.source, c.comma, c.want, got, covered)
    }
  }
}
