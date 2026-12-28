package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestPrintNodesFollowTheirKind verifies the text and the coverage PrintNode
// reports for each kind it lays out, and the source text it keeps for the rest.
//
//  1. Print lists, imports, calls, functions, blocks and statements within a
//     width they fit and one they exceed.
//  2. Print what holds a comment or an unknown part over several lines, below
//     every kind that has children, and require that it is reported as uncovered,
//     also to a caller that stops at the first uncovered part.
//  3. Take a part away from a parsed node, and require its source text. A
//     property that has no name yet keeps its text, too.
//  4. Hand each printer no node, and nodes that stand in no source.
//
// @evidence contracts/testing.md#behavioral-verification The whole printed text and the coverage flag are compared, on which the format rule bases its edits.
// @evidence contracts/testing.md#independent-expectations The printed texts are authored by hand in the layout Prettier documents.
// @evidence contracts/testing.md#distinguishing-cases The same shapes stand below and above the width, a hugged argument fits or its header does not, and a comment is kept on one line but reported over several.
// @evidence contracts/testing.md#execution-ownership The sources are parsed in this process, without a disk, checker or child process.
func TestPrintNodesFollowTheirKind(t *testing.T) {
  const (
    array      = shimast.KindArrayLiteralExpression
    arrow      = shimast.KindArrowFunction
    block      = shimast.KindBlock
    call       = shimast.KindCallExpression
    cases      = shimast.KindCaseBlock
    cast       = shimast.KindAsExpression
    prefix     = shimast.KindTypeAssertionExpression
    construct  = shimast.KindNewExpression
    exports    = shimast.KindNamedExports
    expression = shimast.KindExpressionStatement
    function   = shimast.KindFunctionExpression
    imports    = shimast.KindNamedImports
    module     = shimast.KindImportDeclaration
    object     = shimast.KindObjectLiteralExpression
    paren      = shimast.KindParenthesizedExpression
    result     = shimast.KindReturnStatement
    ternary    = shimast.KindConditionalExpression
    thrown     = shimast.KindThrowStatement
  )
  const names = "{\n  alpha,\n  bravo,\n  charlie,\n  delta,\n  echo,\n}"
  const nested = "outer(() => {\n  inner(() => {\n    deep();\n  });\n})"
  empty := func(list *shimast.NodeList) { list.Nodes = []*shimast.Node{nil} }
  for _, c := range []struct {
    source string
    kind   shimast.Kind
    width  int
    damage func(*shimast.Node)
    // want is the printed text, or empty for a node that has to be uncovered.
    want string
  }{
    {source: "x = [1, 2, 3];", kind: array, want: "[1, 2, 3]"},
    {source: "x = [\"alpha\", \"beta\", \"gamma\"];", kind: array, width: 20, want: "[\n  \"alpha\",\n  \"beta\",\n  \"gamma\",\n]"},
    {source: "x = [100000, 200000, 300000, 4];", kind: array, width: 20, want: "[\n  100000, 200000,\n  300000, 4,\n]"},
    {source: "x = [~1, ~2];", kind: array, width: 6, want: "[\n  ~1,\n  ~2,\n]"},
    {source: "x = { a: 1 };", kind: object, want: "{ a: 1 }"},
    {source: "x = { m() };", kind: object, want: "{ m() }"},
    {source: "x = { a: /* note */ b };", kind: object},
    {source: "x = {.a};", kind: object, want: "{ .a }"},
    {source: "x = { .a };", kind: object, want: "{ .a }"},
    {source: "x = {\n  .a\n};", kind: object, want: "{\n  .a,\n}"},
    {source: "x = { aa: 1, bb: 2, cc: 3 };", kind: object, width: 20, want: "{\n  aa: 1,\n  bb: 2,\n  cc: 3,\n}"},
    {source: "x = ({ aa: 1, bb: 2, cc: 3 });", kind: paren, width: 20, want: "({\n  aa: 1,\n  bb: 2,\n  cc: 3,\n})"},

    {source: "x = { aa: 1, bb: 2 } as T;", kind: cast, width: 20, want: "{\n  aa: 1,\n  bb: 2,\n} as T"},
    {source: "x = <T>{ aa: 1, bb: 2 };", kind: prefix, width: 19, want: "<T>{ aa: 1, bb: 2 }"},
    {source: "x = <T>{ aa: 1, bb: 2 };", kind: prefix, width: 18, want: "<T>{\n  aa: 1,\n  bb: 2,\n}"},
    {source: "x = <T>run(aaaaaa, bbbbbb);", kind: prefix, width: 20, want: "<T>run(aaaaaa, bbbbbb)"},
    {source: "x = { aa: 1, bb: 2 } /* note */ as T;", kind: cast, width: 20, want: "{ aa: 1, bb: 2 } /* note */ as T"},
    {source: "x = y as {\n  a: 1;\n};", kind: cast},

    {source: "export { a, b };", kind: exports, want: "{ a, b }"},
    {source: "export { alpha, bravo, charlie, delta, echo };", kind: exports, width: 20, want: names},
    {source: "import { a, b } from \"x\";", kind: imports, want: "{ a, b }"},
    {source: "import { alpha, bravo, charlie, delta, echo } from \"x\";", kind: imports, width: 20, want: names},
    {source: "import { a } from \"x\";", kind: module, want: "import { a } from \"x\";"},
    {source: "import { a } from \"x\"", kind: module, want: "import { a } from \"x\""},
    {source: "import type { A } from \"x\";", kind: module, want: "import type { A } from \"x\";"},
    {source: "import { alpha, bravo, charlie, delta, echo } from \"x\";", kind: module, width: 54, want: "import " + names + " from \"x\";"},
    {source: "import { alpha, bravo, charlie, delta, echo } from \"x\";", kind: module, width: 55, want: "import { alpha, bravo, charlie, delta, echo } from \"x\";"},
    {source: "import type { alpha, bravo, charlie, delta, echo } from \"x\"", kind: module, width: 40, want: "import type " + names + " from \"x\""},
    {source: "import Default, { alpha, bravo, charlie, delta, echo } from \"x\";", kind: module, width: 40, want: "import Default, " + names + " from \"x\";"},
    {source: "import Default from \"x\";", kind: module, want: "import Default from \"x\";"},
    {source: "import * as ns from \"x\";", kind: module, want: "import * as ns from \"x\";"},
    {source: "import \"x\";", kind: module, want: "import \"x\";"},
    {source: "import { a /* note */, b } from \"x\";", kind: module, want: "import { a /* note */, b } from \"x\";"},
    {source: "import { a } from \"x\" assert { type: \"json\" };", kind: module, want: "import { a } from \"x\" assert { type: \"json\" };"},

    {source: "foo(a, b);", kind: call, want: "foo(a, b)"},
    {source: "new Foo(a, b);", kind: construct, want: "new Foo(a, b)"},
    {source: "new Foo(aaaaaa, bbbbbb, cccccc);", kind: construct, width: 20, want: "new Foo(\n  aaaaaa,\n  bbbbbb,\n  cccccc,\n)"},
    {source: "save({ id: value });", kind: call, width: 30, want: "save({ id: value })"},
    {source: "save({ alpha: first, beta: second });", kind: call, width: 30, want: "save({\n  alpha: first,\n  beta: second,\n})"},
    {source: "register(alphaArg, betaArg, { key: value });", kind: call, width: 24, want: "register(\n  alphaArg,\n  betaArg,\n  { key: value },\n)"},
    {source: "register(name, () => { handle(); });", kind: call, want: "register(name, () => {\n  handle();\n})"},
    {source: "process(alphaArgument, betaArgument, () => { run(); });", kind: call, width: 30, want: "process(\n  alphaArgument,\n  betaArgument,\n  () => {\n    run();\n  },\n)"},
    {source: "stocks.find((stock) => stock.id === wantedId);", kind: call, width: 24, want: "stocks.find(\n  (stock) =>\n    stock.id ===\n    wantedId,\n)"},
    {source: "outer(() => { inner(() => { deep(); }); });", kind: call, want: nested},
    {source: nested + ";", kind: call, want: nested},
    {source: "foo<>(a);", kind: call},
    {source: "it(\"a\", () => {});", kind: call, want: "it(\"a\", () => {})"},
    {source: "this.#it(\"a\", () => {});", kind: call, want: "this.#it(\"a\", () => {})"},
    {source: "foo(() => {}, target);", kind: call, want: "foo(() => {}, target)"},
    {source: "foo(() => { a(); }, `x`);", kind: call, want: "foo(() => {\n  a();\n}, `x`)"},
    {source: "foo(() => { a(); }, `x\n${b}`);", kind: call},
    {source: "foo(() => { a(); }, { ...b });", kind: call, want: "foo(\n  () => {\n    a();\n  },\n  { ...b },\n)"},

    {source: "x = () => { doStuff(); return 1; };", kind: arrow, want: "() => {\n  doStuff();\n  return 1;\n}"},
    {source: "x = (\n  a: string,\n  b: number\n) => { return a; };", kind: arrow},
    {source: "x = (\n  a: string\n) => run(a);", kind: arrow},
    {source: "x = function () { step(); };", kind: function, want: "function () {\n  step();\n}"},
    {source: "x = () => {};", kind: block, want: "{}"},
    {source: "x = () => {\n  setup();\n\n  teardown();\n};", kind: block, want: "{\n  setup();\n\n  teardown();\n}"},
    {source: "foo(() => { /* note */ });", kind: call, want: "foo(() => {\n  /* note */\n})"},
    {source: "foo(() => {\n  // note\n});", kind: call},
    {source: "run(() => {\n  a();\n  // note\n  b();\n});", kind: call},
    {source: "run(() => {\n  do {\n    a();\n  } while (ready);\n});", kind: call},
    {source: "x = [() => {\n  // note\n}];", kind: array},
    {source: "x = { a: () => {\n  // note\n} };", kind: object},
    {source: "x = (() => {\n  // note\n});", kind: paren},
    {source: "x = (() => {\n  // note\n}) as T;", kind: cast},
    {source: "new Foo(() => {\n  // note\n});", kind: construct},
    {source: "x = function () {\n  // note\n};", kind: function},
    {source: "function f() { return () => {\n  // note\n}; }", kind: result},
    {source: "foo(() => {\n  // note\n});", kind: expression},
    {source: "export { a\n  as b };", kind: exports},
    {source: "import { a\n  as b } from \"x\";", kind: imports},
    {source: "import { a\n  as b } from \"x\";", kind: module},

    {source: "foo() /* note */;", kind: expression, want: "foo() /* note */;"},
    {source: "function f() { return x /* note */; }", kind: result, want: "return x /* note */;"},
    {source: "x = (y) => (a ? b : c);", kind: arrow, want: "(y) => (a ? b : c)"},
    {source: "x = (y) => (a ? b : c);", kind: arrow, width: 12, want: "(y) =>\n  a ? b : c"},
    {source: "x = (y) => ({}.a && b);", kind: arrow, want: "(y) => ({}.a && b)"},
    {source: "x = (y) => (a /* note */ && b);", kind: arrow, want: "(y) => a /* note */ && b"},
    {source: "x = (y) => (/* note */ a && b);", kind: arrow},
    {source: "x = flag ? (alpha && bravo) : (charlie ?? delta);", kind: ternary, width: 24, want: "flag\n  ? alpha && bravo\n  : (charlie ?? delta)"},
    {source: "x = a ? /* note */ b : c;", kind: ternary},
    {source: "for (let i = flag ? (\"alpha\" in box) : second; ; ) {}", kind: ternary, width: 24, want: "flag\n  ? (\"alpha\" in box)\n  : second"},
    {source: "for (let i = flag ? first : (second ? third : (y) => key in box); ; ) {}", kind: ternary, width: 32, want: "flag\n  ? first\n  : (second\n      ? third\n      : (y) => key in box)"},
    {source: "let i = flag ? first : (second ? third : (y) => key in box);", kind: ternary, width: 32, want: "flag\n  ? first\n  : second\n    ? third\n    : (y) => key in box"},
    {source: "for (let f = () => (flag ? first : (y) => key in box); ; ) {}", kind: arrow, width: 24, want: "() => (flag\n  ? first\n  : (y) => key in box)"},
    {source: "function f() { return; }", kind: result, want: "return;"},
    {source: "function f() { return { aa: 1, bb: 2, cc: 3 }; }", kind: result, width: 20, want: "return {\n  aa: 1,\n  bb: 2,\n  cc: 3,\n};"},
    {source: "throw ;", kind: thrown, want: "throw ;"},
    {source: "switch (a) {}", kind: cases, want: "{\n}"},
    {source: "switch (a) { case 1: }", kind: cases, want: "{\n  case 1:\n}"},
    {source: "switch (a) { case 1: { b(); } }", kind: cases, want: "{\n  case 1: {\n    b();\n  }\n}"},
    {source: "switch (a) { case 1: { b(); } break; }", kind: cases, want: "{\n  case 1:\n    {\n      b();\n    }\n    break;\n}"},
    {source: "switch (a) { case 1: b();", kind: cases, want: "{ case 1: b();"},
    {source: "type Alias = number;", kind: shimast.KindTypeAliasDeclaration, want: "type Alias = number;"},

    {source: "x = [a,  b];", kind: array, want: "[a,  b]", damage: func(node *shimast.Node) { node.AsArrayLiteralExpression().Elements = nil }},
    {source: "x = [a,  b];", kind: array, want: "[a,  b]", damage: func(node *shimast.Node) { empty(node.AsArrayLiteralExpression().Elements) }},
    {source: "x = { a,  b };", kind: object, want: "{ a,  b }", damage: func(node *shimast.Node) { node.AsObjectLiteralExpression().Properties = nil }},
    {source: "x = { a,  b };", kind: object, want: "{ a,  b }", damage: func(node *shimast.Node) { empty(node.AsObjectLiteralExpression().Properties) }},
    {source: "export { a,  b };", kind: exports, want: "{ a,  b }", damage: func(node *shimast.Node) { node.AsNamedExports().Elements = nil }},
    {source: "export { a,  b };", kind: exports, want: "{ a,  b }", damage: func(node *shimast.Node) { empty(node.AsNamedExports().Elements) }},
    {source: "import { a,  b } from \"x\";", kind: imports, want: "{ a,  b }", damage: func(node *shimast.Node) { node.AsNamedImports().Elements = nil }},
    {source: "import { a,  b } from \"x\";", kind: imports, want: "{ a,  b }", damage: func(node *shimast.Node) { empty(node.AsNamedImports().Elements) }},
    {source: "x = () => { a(); };", kind: block, want: "{ a(); }", damage: func(node *shimast.Node) { node.AsBlock().Statements = nil }},
    {source: "x = () => { a(); };", kind: block, want: "{ a(); }", damage: func(node *shimast.Node) { empty(node.AsBlock().Statements) }},
    {source: "x = () => { a(); };", kind: arrow, want: "() => { a(); }", damage: func(node *shimast.Node) { node.AsArrowFunction().Body = nil }},
    {source: "x = function () { a(); };", kind: function, want: "function () { a(); }", damage: func(node *shimast.Node) { node.AsFunctionExpression().Body = nil }},
    {source: "x = ( a );", kind: paren, want: "( a )", damage: func(node *shimast.Node) { node.AsParenthesizedExpression().Expression = nil }},
    {source: "foo( a );", kind: expression, want: "foo( a );", damage: func(node *shimast.Node) { node.AsExpressionStatement().Expression = nil }},
  } {
    file := parseTS(t, c.source+"\n")
    node := firstNodeOfKind(t, file, c.kind)
    if c.damage != nil {
      c.damage(node)
    }
    options := DefaultPrintOptions()
    if c.width != 0 {
      options.PrintWidth = c.width
    }
    doc, covered := PrintNode(NewPrintContext(file, options), node)
    if covered != (c.want != "") {
      t.Errorf("%s: covered is %v", c.source, covered)
    } else if got := Print(doc, options); covered && got != c.want {
      t.Errorf("%s within %d:\nwant %q\ngot  %q", c.source, options.PrintWidth, c.want, got)
    }
    if c.want == "" {
      strict := NewPrintContext(file, options)
      strict.coveredOnly = true
      if _, covered := PrintNode(strict, node); covered {
        t.Errorf("%s: covered for a caller that needs the whole", c.source)
      }
    }
  }

  ctx := NewPrintContext(parseTS(t, "x;\n"), DefaultPrintOptions())
  for name, print := range map[string]func(*PrintContext, *shimast.Node) (Doc, bool){
    "any": PrintNode, "array": printArrayLiteral, "arrow": printArrowFunction, "block": printBlock,
    "exports": printNamedExports, "expression": printExpressionStatement, "function": printFunctionExpression,
    "import": printImportDeclaration, "imports": printNamedImports, "object": printObjectLiteral,
    "parenthesized": printParenthesizedExpression, "return": printReturnStatement,
  } {
    if doc, covered := print(ctx, nil); !doc.IsNil() || !covered {
      t.Errorf("%s: a missing node is covered and prints nothing, got kind %d and %v", name, doc.Kind, covered)
    }
  }
  factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  body := factory.NewBlock(nil, false)
  made := factory.NewArrowFunction(nil, nil, nil, nil, nil, nil, body)
  if doc, covered := PrintNode(ctx, made); Print(doc, ctx.Opts) != "" || !covered {
    t.Errorf("a node without a source prints nothing, got %q and %v", Print(doc, ctx.Opts), covered)
  }
}
