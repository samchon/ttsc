package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestPrintCallsAndConstructions verifies the printed text of calls and `new`
// expressions, and what the printers do with a node or argument they lack.
//
//  1. Print a wide call under each trailing comma mode.
//  2. Print calls with an optional token, type arguments and no arguments.
//  3. Replace the argument list by one that holds no node, and require the
//     source text.
//  4. Print a missing node and a missing list.
//
// @evidence contracts/testing.md#behavioral-verification The printers are called directly because the format rule never passes a missing node, yet they must not lose text or fail on one.
// @evidence contracts/testing.md#independent-expectations The printed texts are authored by hand.
// @evidence contracts/testing.md#distinguishing-cases Only "all" puts a comma behind the last argument, and `new Foo` keeps its missing parentheses while a missing list prints an empty pair.
// @evidence contracts/testing.md#execution-ownership The sources are parsed in this process, without a disk, checker or child process.
func TestPrintCallsAndConstructions(t *testing.T) {
  type printer = func(*PrintContext, *shimast.Node) (Doc, bool)
  const wide = "process(aaaaaaaaa, bbbbbbbbb, ccccccccc)"
  call, construct := shimast.KindCallExpression, shimast.KindNewExpression
  for _, c := range []struct {
    source string
    kind   shimast.Kind
    comma  string
    width  int
    broken bool
    want   string
  }{
    {source: wide, kind: call, width: 20, comma: "all", want: "process(\n  aaaaaaaaa,\n  bbbbbbbbb,\n  ccccccccc,\n)"},
    {source: wide, kind: call, width: 20, comma: "es5", want: "process(\n  aaaaaaaaa,\n  bbbbbbbbb,\n  ccccccccc\n)"},
    {source: wide, kind: call, width: 20, comma: "none", want: "process(\n  aaaaaaaaa,\n  bbbbbbbbb,\n  ccccccccc\n)"},
    {source: "foo?.(x)", kind: call, want: "foo?.(x)"},
    {source: "foo<A, B>(x)", kind: call, want: "foo<A, B>(x)"},
    {source: "new Foo<A, B>(x)", kind: construct, want: "new Foo<A, B>(x)"},
    {source: "new Foo", kind: construct, want: "new Foo"},
    {source: "foo(a, b)", kind: call, broken: true, want: "foo(a, b)"},
    {source: "new Foo(a, b)", kind: construct, broken: true, want: "new Foo(a, b)"},
  } {
    file := parseTS(t, c.source+";\n")
    node := firstNodeOfKind(t, file, c.kind)
    options := DefaultPrintOptions()
    if c.width != 0 {
      options.PrintWidth, options.TrailingComma = c.width, c.comma
    }
    print := printer(printCallExpression)
    if c.kind == construct {
      print = printNewExpression
    }
    if c.broken {
      if c.kind == construct {
        node.AsNewExpression().Arguments.Nodes = []*shimast.Node{nil}
      } else {
        node.AsCallExpression().Arguments.Nodes = []*shimast.Node{nil}
      }
    }
    ctx := NewPrintContext(file, options)
    doc, _ := print(ctx, node)
    if got := Print(doc, ctx.Opts); got != c.want {
      t.Errorf("%s with %q: want %q, got %q", c.source, c.comma, c.want, got)
    }
  }

  ctx := NewPrintContext(parseTS(t, "foo();\n"), DefaultPrintOptions())
  for name, print := range map[string]printer{"call": printCallExpression, "new": printNewExpression, "node": PrintNode} {
    if doc, _ := print(ctx, nil); !doc.IsNil() {
      t.Errorf("%s: a missing node prints nothing, got kind %d", name, doc.Kind)
    }
  }
  if _, covered := PrintNode(ctx, nil); !covered {
    t.Error("a missing node is covered")
  }
  if doc, _ := printArgList(ctx, nil, true, false, false); Print(doc, ctx.Opts) != "()" {
    t.Errorf("a missing list prints an empty pair, got %q", Print(doc, ctx.Opts))
  }
}
