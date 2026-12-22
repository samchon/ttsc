package linthost

import (
  "encoding/json"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestASTSelectorTriesOnlyTheKindsItCanMatch verifies a selector knows its kinds
// once it is parsed, and that a file gives it only its nodes of those kinds.
//
// Every selector walked the whole file and compared the name of each node, and
// several rules walked it for a few kinds (#2538).
//
//  1. Parse selectors of each form. Require their kinds, or none for a selector
//     that can match any node.
//  2. Match every ESTree name and every form over the syntax corpus. Require the
//     same nodes as from trying all of them.
//  3. Run the rules over the nodes of a file, then over an empty list. Require
//     that the empty list changes the result, because a rule that walks for
//     itself keeps it.
//
// @evidence contracts/testing.md#behavioral-verification The selector parser, the matcher and registered rules run over parsed files, and their matches and reports are compared.
// @evidence contracts/testing.md#independent-expectations The kinds and report counts are authored, and the search through all nodes decides the matches without the kinds.
// @evidence contracts/testing.md#distinguishing-cases Subjects on the left of a sibling, alternatives, intersections and negations each narrow by another path, and the corpus holds every kind.
// @evidence contracts/testing.md#execution-ownership Virtual files and direct calls need no Program or process.
func TestASTSelectorTriesOnlyTheKindsItCanMatch(t *testing.T) {
  parse := func(source string) *astSelector {
    selector, err := parseASTSelector(source)
    if err != nil {
      t.Fatalf("parseASTSelector(%q): %v", source, err)
    }
    return selector
  }

  call, access, element := shimast.KindCallExpression, shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression
  forms := map[string][]shimast.Kind{
    "CallExpression":                             {call},
    "callexpression[callee.name='eval']":         {call},
    "MemberExpression":                           {access, element},
    "MemberExpression:not(CallExpression)":       {access, element},
    "MemberExpression:is(CallExpression, Super)": {},
    ":is(CallExpression, MemberExpression)":      {call, access, element},
    "CallExpression, MemberExpression":           {call, access, element},
    ":is(CallExpression, *)":                     nil,
    "Program > ExpressionStatement":              {shimast.KindExpressionStatement},
    "FunctionDeclaration CallExpression":         {call},
    "IfStatement ~ ReturnStatement":              {shimast.KindReturnStatement},
    "!IfStatement ~ ReturnStatement":             {shimast.KindIfStatement, shimast.KindReturnStatement},
    "!IfStatement + ReturnStatement":             {shimast.KindIfStatement, shimast.KindReturnStatement},
    "!IfStatement > Block":                       {shimast.KindBlock},
    "NoSuchNode":                                 {},
    "*":                                          nil,
    ".callee":                                    nil,
    "[name='a']":                                 nil,
    ":not(CallExpression)":                       nil,
    ":has(CallExpression)":                       nil,
    ":statement":                                 nil,
    ":first-child":                               nil,
  }
  sources := make([]string, 0, len(forms)+len(astSelectorAliases))
  for source, want := range forms {
    sources = append(sources, source)
    got := parse(source).kinds
    want = slices.Clone(want)
    slices.Sort(want)
    if (got == nil) != (want == nil) || !slices.Equal(got, want) {
      t.Errorf("%s can match the kinds %v, want %v", source, got, want)
    }
  }
  for name := range astSelectorAliases {
    sources = append(sources, name)
  }

  matched := map[string]bool{}
  for _, corpus := range formatSyntaxCorpus() {
    name := "/virtual/" + corpus.name + corpus.ext
    file := parseTSFile(t, name, corpus.text)
    if corpus.ext == ".tsx" {
      file = parseTSXFile(t, name, corpus.text)
    }
    ctx := &Context{File: file, fileMemo: &fileMemo{}}
    for _, source := range sources {
      selector := parse(source)
      got := matchASTSelector(ctx, selector)
      selector.kinds = nil
      if want := matchASTSelector(ctx, selector); !slices.Equal(got, want) {
        t.Errorf("%s: %s selects %d nodes, want %d", corpus.name, source, len(got), len(want))
      }
      matched[source] = matched[source] || len(got) != 0
    }
  }
  for name := range astSelectorAliases {
    if !matched[name] {
      t.Errorf("no node of the corpus is a %s", name)
    }
  }

  for _, rule := range []struct {
    name, options, source string
    // listed and empty are the reports over the nodes of the file and over none.
    listed, empty int
  }{
    {name: "no-restricted-syntax", options: `"DebuggerStatement"`, source: "debugger;\n", listed: 1},
    {name: "typescript/no-restricted-types", options: `{"types":{"Foo":true}}`, source: "let a: Foo;\n", listed: 1},
    {name: "react/immutability", source: "function App(props) {\n  props.a = 1;\n  return <div />;\n}\n", listed: 1},
    {name: "tanstack-query/no-rest-destructuring", source: "import { useQuery } from '@tanstack/react-query';\nconst query = useQuery({});\nconst { data, ...rest } = query;\n", listed: 1},
    {name: "no-irregular-whitespace", source: "const a = '\u00a0';\n", empty: 1},
    {name: "unicorn/string-content", options: `{"patterns":{"no":"yes"}}`, source: "const a = 'no';\n", listed: 1},
    {name: "unicorn/template-indent", source: "if (a) {\n  b;\n}\nconst c = dedent`\n        d\n`;\n", listed: 1},
  } {
    file := parseTSXFile(t, "/virtual/rule.tsx", rule.source)
    for _, nodes := range []*fileNodes{newFileNodes(file), {}} {
      reports := 0
      registered := LookupRule(rule.name)
      if registered == nil {
        t.Fatalf("no rule %s", rule.name)
      }
      registered.Check(&Context{
        File:     file,
        Severity: SeverityError,
        Options:  json.RawMessage(rule.options),
        rule:     registered,
        collect:  func(*Finding) { reports++ },
        fileMemo: &fileMemo{values: map[any]any{fileNodesKey{}: nodes}},
      }, file.AsNode())
      want := rule.listed
      if len(nodes.lists) == 0 {
        want = rule.empty
      }
      if reports != want {
        t.Errorf("%s: %d reports from %d kinds of nodes, want %d", rule.name, reports, len(nodes.lists), want)
      }
    }
  }
}
