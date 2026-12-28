package linthost

import (
  "slices"
  "strings"
  "testing"
)

// TestASTSelectorsSelectByTheEsqueryGrammar verifies which nodes each form of
// the selector language selects.
//
// Selectors inside :has saw the parents of its node, and `!A + B` missed an A
// whose preceding sibling was no A (#2612). An empty list had no length (#3728),
// and a text with two signs passed for a BigInt (#3729). Most other forms had no
// case that a near miss of the matcher would fail.
//
//  1. Parse sources that hold both a target and its nearest non-target. A long
//     list and one with holes test the search for the place of a node (#2954).
//  2. Match one selector form each.
//  3. Require the source texts of exactly the selected nodes, in source order.
//
// @evidence contracts/testing.md#behavioral-verification parseASTSelector and matchASTSelector run over parsed sources, and the texts of all selected nodes are compared.
// @evidence contracts/testing.md#independent-expectations The authored texts follow the esquery 1.7 selector definitions, except that `!A + B` selects A as its README documents and its code does not.
// @evidence contracts/testing.md#distinguishing-cases Each combinator, operator, class, alias and field meets a node that only a neighbouring form would select.
// @evidence contracts/testing.md#execution-ownership Virtual sources and direct calls need no Program or process; the configuration case owns the refused selectors.
func TestASTSelectorsSelectByTheEsqueryGrammar(t *testing.T) {
  body := "{\n  return 1;\n}"
  for _, group := range []struct {
    source string
    // rows hold a selector and the texts of the nodes it selects.
    rows [][]string
  }{
    {source: "debugger;\nfirst();\nsecond();\nthird();\n", rows: [][]string{
      {"ExpressionStatement > Identifier"},
      {"ExpressionStatement > CallExpression > Identifier", "first", "second", "third"},
      {"DebuggerStatement + ExpressionStatement", "first();"},
      {"DebuggerStatement ~ ExpressionStatement", "first();", "second();", "third();"},
      {"ExpressionStatement + DebuggerStatement"},
      {"ExpressionStatement ~ DebuggerStatement"},
      {"!DebuggerStatement + ExpressionStatement", "debugger;"},
      {"!DebuggerStatement ~ ExpressionStatement", "debugger;"},
      {"!DebuggerStatement + DebuggerStatement"},
      {"!ExpressionStatement + ExpressionStatement", "first();", "second();", "third();"},
      {"ExpressionStatement:has(DebuggerStatement ~ *)"},
      {"ExpressionStatement:nth-last-child(2)", "second();"},
      {"ExpressionStatement:not(DebuggerStatement, :last-child)", "first();", "second();"},
      {"Identifier:nth-child(0)"},
      {"DebuggerStatement, ExpressionStatement:last-child", "debugger;", "third();"},
      {":is(DebuggerStatement, WithStatement)", "debugger;"},
      {"Identifier[name!='first']", "second", "third"},
      {"Identifier[name!=/^[ft]/]", "second"},
      {"Identifier[name!=type(string)]"},
      {"DebuggerStatement[name!='first']", "debugger;"},
    }},
    {source: strings.Repeat("a;\n", 1499) + "b;\n" + "c;\n" + strings.Repeat("a;\n", 499), rows: [][]string{
      {"ExpressionStatement:nth-child(1500)", "b;"},
      {"ExpressionStatement:nth-last-child(501)", "b;"},
      {"ExpressionStatement:has(Identifier[name='b']) + ExpressionStatement", "c;"},
      {"ExpressionStatement:nth-child(2001)"},
    }},
    {source: "[, , a, , b];\n", rows: [][]string{
      {"ArrayExpression > *:nth-child(3)", "a"},
      {"ArrayExpression > *:nth-last-child(1)", "b"},
    }},
    {source: "function outer() " + body + "\n", rows: [][]string{
      {"Block:has(FunctionDeclaration Block)"},
      {"Block:has(FunctionDeclaration > Block)"},
      {"Block:has(FunctionDeclaration NumericLiteral)"},
      {"Block:has(Block.body)"},
      {"ReturnStatement:has(ReturnStatement:last-child)"},
      {"Block:has(Block NumericLiteral)", body},
      {"Block:has(> ReturnStatement)", body},
      {"Block:has(> NumericLiteral)"},
      {"Block:has(~ ReturnStatement)"},
      {"Block:has(+ ReturnStatement)"},
    }},
    {source: "let a, b = 1;\nfunction f(): void;\n", rows: [][]string{
      {"VariableDeclaration[init]", "b = 1"},
      {"FunctionDeclaration[async]", "function f(): void;"},
      {"VariableDeclaration[async]"},
    }},
    {source: "f(1, 2, 3);\ng('a', 'b', 'c');\nh(1n, 2n, 3n);\n", rows: [][]string{
      {"NumericLiteral[value<2]", "1"},
      {"NumericLiteral[value<=2]", "1", "2"},
      {"NumericLiteral[value>2]", "3"},
      {"NumericLiteral[value>=2]", "2", "3"},
      {"StringLiteral[value<'b']", "'a'"},
      {"StringLiteral[value<='b']", "'a'", "'b'"},
      {"StringLiteral[value>'b']", "'c'"},
      {"StringLiteral[value>='b']", "'b'", "'c'"},
      {"BigIntLiteral[value<2]", "1n"},
      {"BigIntLiteral[value<=2]", "1n", "2n"},
      {"BigIntLiteral[value>2]", "3n"},
      {"BigIntLiteral[value>=2]", "2n", "3n"},
      {"BigIntLiteral[value>'-5']", "1n", "2n", "3n"},
      {"BigIntLiteral[value>'--5']"},
      {"BigIntLiteral[value>'0x-5']"},
      {"CallExpression > *[value!=type(string)]", "f", "1", "2", "3", "g", "h", "1n", "2n", "3n"},
    }},
    {source: "f();\nf(1);\nnew A;\nnew A(1);\n[];\n[1];\nfunction g() {}\nfunction h(a) {\n  a;\n}\n", rows: [][]string{
      {"CallExpression[arguments.length=0]", "f()"},
      {"CallExpression[arguments]", "f()", "f(1)"},
      {"NewExpression[arguments.length=0]", "new A"},
      {"ArrayExpression[elements.length=0]", "[]"},
      {"FunctionDeclaration[params.length=0]", "function g() {}"},
      {"Block[body.length=0]", "{}"},
    }},
    {source: "f(1e21, 1e20, 1e-6, 1e-7);\n", rows: [][]string{
      {"NumericLiteral[value='1e+21']", "1e21"},
      {"NumericLiteral[value='100000000000000000000']", "1e20"},
      {"NumericLiteral[value='0.000001']", "1e-6"},
      {"NumericLiteral[value='1e-7']", "1e-7"},
    }},
    {source: "debugger;\nlet a = 1;\ntype T = 1;\n", rows: [][]string{
      {":statement", "debugger;", "let a = 1;", "a = 1", "type T = 1;"},
      {":declaration", "a = 1", "type T = 1;"},
    }},
    {source: "const { a } = b;\n", rows: [][]string{
      {":pattern", "{ a }", "a", "b"},
      {":expression", "a", "b"},
    }},
    {source: "a = 1;\na += 1;\na + 1;\n", rows: [][]string{
      {"AssignmentExpression", "a = 1", "a += 1"},
    }},
    {source: "a && b;\na || b;\na ?? b;\na + b;\n", rows: [][]string{
      {"LogicalExpression", "a && b", "a || b", "a ?? b"},
    }},
    {source: "f(() => this.a, b[0], <T>c, d!);\nclass A extends B {\n  static x = super.y;\n}\n", rows: [][]string{
      {"ArrowFunctionExpression", "() => this.a"},
      {"ThisExpression", "this"},
      {"MemberExpression", "this.a", "b[0]", "super.y"},
      {"TSTypeAssertion", "<T>c"},
      {"TSNonNullExpression", "d!"},
      {"Super", "super"},
    }},
    {source: "var a;\nlet b;\nconst c = 1;\nusing d = e;\nasync function h() {\n  await using f = g;\n}\n", rows: [][]string{
      {"VariableDeclaration[kind='var']", "a"},
      {"VariableDeclaration[kind='let']", "b"},
      {"VariableDeclaration[kind='const']", "c = 1"},
      {"VariableDeclaration[kind='using']", "d = e"},
      {"VariableDeclaration[kind='await using']", "f = g"},
      {"FunctionDeclaration[kind]"},
    }},
    {source: "function* g() {}\nfunction h() {}\n", rows: [][]string{
      {"FunctionDeclaration[generator=true]", "function* g() {}"},
      {"FunctionDeclaration[generator=false]", "function h() {}"},
      {"Identifier[generator]"},
    }},
    {source: "class A {\n  static a = 1;\n  readonly b = 2;\n}\n", rows: [][]string{
      {"PropertyDeclaration[static=true]", "static a = 1;"},
      {"PropertyDeclaration[static=false]", "readonly b = 2;"},
      {"PropertyDeclaration[readonly=true]", "readonly b = 2;"},
      {"PropertyDeclaration[readonly=false]", "static a = 1;"},
      {"Identifier[static], Identifier[readonly]"},
    }},
    {source: "a?.b;\nc.d;\ne[f];\n", rows: [][]string{
      {"MemberExpression[optional=true]", "a?.b"},
      {"MemberExpression[optional=false]", "c.d", "e[f]"},
      {"MemberExpression[computed=true]", "e[f]"},
      {"MemberExpression[computed=false]", "a?.b", "c.d"},
      {"*.object", "a", "c", "e"},
      {"*.property", "b", "d", "f"},
    }},
    {source: "a + b;\nlet c: D.E;\n", rows: [][]string{
      {"*.left", "a", "D"},
      {"*.right", "b", "E"},
    }},
    {source: "if (a) b();\nelse c();\nd ? e : f;\n", rows: [][]string{
      {"*.consequent", "b();", "e"},
      {"*.alternate", "c();", "f"},
    }},
    {source: "for (i = 0; ; i++) {}\nlet a = 1;\n", rows: [][]string{
      {"*.init", "i = 0", "1"},
      {"*.update", "i++"},
    }},
    {source: "import 'a';\nexport * from 'b';\n", rows: [][]string{
      {"*.source", "'a'", "'b'"},
    }},
    {source: "[a, b];\nconst [c] = d;\n({ e: 1 });\nconst { f } = g;\n", rows: [][]string{
      {"*.elements", "a", "b", "c", "f"},
      {"*.properties", "e: 1", "f"},
    }},
    {source: `f('\b', '\f', '\n', '\r', '\t', '\v', '\'', 'n');`, rows: [][]string{
      {`StringLiteral[value='\b']`, `'\b'`},
      {`StringLiteral[value='\f']`, `'\f'`},
      {`StringLiteral[value='\n']`, `'\n'`},
      {`StringLiteral[value='\r']`, `'\r'`},
      {`StringLiteral[value='\t']`, `'\t'`},
      {`StringLiteral[value='\v']`, `'\v'`},
      {`StringLiteral[value='\'']`, `'\''`},
    }},
    {source: `f('a\nb', 'a/b', 'ab');`, rows: [][]string{
      {`StringLiteral[value=/a[/]b/]`, `'a/b'`},
      {`StringLiteral[value=/^b$/]`},
      {`StringLiteral[value=/^b$/m]`, `'a\nb'`},
      {`StringLiteral[value=/a.b/]`, `'a/b'`},
      {`StringLiteral[value=/a.b/s]`, `'a\nb'`, `'a/b'`},
    }},
  } {
    file := parseTS(t, group.source)
    for _, row := range group.rows {
      source, want := row[0], row[1:]
      selector, err := parseASTSelector(source)
      if err != nil {
        t.Errorf("parseASTSelector(%q): %v", source, err)
        continue
      }
      var got []string
      for _, node := range matchASTSelector(&Context{File: file}, selector) {
        got = append(got, nodeText(file, node))
      }
      if !slices.Equal(got, want) {
        t.Errorf("%s in %q selects %q, want %q", source, group.source, got, want)
      }
    }
  }
}
