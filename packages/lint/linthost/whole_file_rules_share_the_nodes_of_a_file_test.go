package linthost

import (
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// TestWholeFileRulesShareTheNodesOfAFile verifies one pass over a file serves
// every rule that searches it, in both of its walks, and ends with the file.
//
// The rules about bindings each walked the whole file up to three times while
// they held its checker, and no-var walked it once more for every `var`
// (#2507, #2509).
//
//  1. Run the two walks of a file. Require one list and one collection of the
//     scopes in both, the source order over several kinds, no growth beyond the
//     nodes the parser counted, and nothing left after the last walk.
//  2. Give each binding rule an empty list and a checker that cannot answer.
//     Require silence, because a rule that walks for itself asks the checker.
//  3. Build the tables of the security, React, solid and prefer-readonly rules
//     from the list of a file, then from an empty one, and require them empty
//     too (#2524).
//  4. Check two `var` declarations of one file. Require both fixes, then none
//     once the names the first one left are emptied.
//
// @evidence contracts/testing.md#behavioral-verification Registered rules and the engine's own passes run over parsed files, and the lists, reports and fixes they leave are read.
// @evidence contracts/testing.md#independent-expectations The authored order of the statements fixes the merged order, and each source breaks its rule by ESLint's documentation.
// @evidence contracts/testing.md#distinguishing-cases Interleaved kinds expose a merge by kind, the second walk a list of its own, and the emptied tables a rule that still walks.
// @evidence contracts/testing.md#execution-ownership Virtual files and direct calls need no Program or process.
func TestWholeFileRulesShareTheNodesOfAFile(t *testing.T) {
  seen, scopes := map[string]*fileNodes{}, map[string]*shadowCollector{}
  var order []shimast.Kind
  record := func(name string, typed bool) *passRule {
    return &passRule{name: name, typed: typed, check: func(ctx *Context, node *shimast.Node) {
      seen[name], scopes[name] = fileNodesOf(ctx), lexicalScopesOf(ctx, node)
      order = nil
      forEachFileNodeOf(ctx, []shimast.Kind{
        shimast.KindIfStatement,
        shimast.KindDebuggerStatement,
        shimast.KindWithStatement,
        shimast.KindReturnStatement,
      }, func(node *shimast.Node) { order = append(order, node.Kind) })
    }}
  }
  engine := newPassRuleEngine(t, record("test/nodes-syntax", false), record("test/nodes-typed", true))
  file := passFiles(t, "nodes", 1, "debugger;\nif (a) {\n  debugger;\n  if (b) return;\n}\ndebugger;\n")[0]
  f := &fileLint{lint: &packageLint{engine: engine, affected: allFilesAffected(), cycle: &cycleMemo{}}, file: file}
  f.prepare()
  f.pending.Store(2)
  f.run(syntaxPass)
  if f.shared.nodes.nodes == nil || f.shared.scopes.scopes == nil {
    t.Fatal("the list or the scopes ended before the second walk")
  }
  f.run(typedPass)
  if seen["test/nodes-syntax"] == nil || seen["test/nodes-syntax"] != seen["test/nodes-typed"] {
    t.Error("the two walks of a file built two lists")
  }
  if scopes["test/nodes-syntax"] == nil || scopes["test/nodes-syntax"] != scopes["test/nodes-typed"] {
    t.Error("the two walks of a file collected its scopes twice")
  }
  if f.shared.nodes.nodes != nil || f.shared.scopes.scopes != nil {
    t.Error("the list or the scopes outlive the file's last walk")
  }
  if list := seen["test/nodes-syntax"]; list != nil && (cap(list.nodes) != file.NodeCount || cap(list.next) != file.NodeCount) {
    t.Errorf("the list grew to %d and %d places for the %d nodes of the parser", cap(list.nodes), cap(list.next), file.NodeCount)
  }
  want := []shimast.Kind{
    shimast.KindDebuggerStatement,
    shimast.KindIfStatement,
    shimast.KindDebuggerStatement,
    shimast.KindIfStatement,
    shimast.KindReturnStatement,
    shimast.KindDebuggerStatement,
  }
  if !slices.Equal(order, want) {
    t.Errorf("visited %v, want %v", order, want)
  }

  check := func(name string, file *shimast.SourceFile, memo *fileMemo, node *shimast.Node) []*Finding {
    var findings []*Finding
    rule := LookupRule(name)
    if rule == nil {
      t.Fatalf("no rule %s", name)
    }
    rule.Check(&Context{
      File:     file,
      Checker:  new(shimchecker.Checker),
      Severity: SeverityError,
      rule:     rule,
      collect:  func(finding *Finding) { findings = append(findings, finding) },
      fileMemo: memo,
    }, node)
    return findings
  }
  for name, source := range map[string]string{
    "prefer-const":      "let value = 1;\nuse(value);\n",
    "no-class-assign":   "class A {}\nA = 1;\n",
    "no-func-assign":    "function f() {}\nf = 1;\n",
    "no-import-assign":  "import a from 'a';\na = 1;\n",
    "no-param-reassign": "function f(a) { a = 1; }\n",
    "no-loop-func":      "let i = 0;\nwhile (i < 3) {\n  i++;\n  fns.push(() => i);\n}\n",

    "unicorn/consistent-destructuring": "const { a } = foo;\nuse(foo.a);\n",
    "unicorn/no-unused-properties":     "const foo = { a: 1, b: 2 };\nuse(foo.a);\nexport {};\n",
  } {
    file := parseTSFile(t, "/virtual/binding.ts", source)
    memo := &fileMemo{values: map[any]any{fileNodesKey{}: &fileNodes{}}}
    if findings := check(name, file, memo, file.AsNode()); len(findings) != 0 {
      t.Errorf("%s walked the file for itself", name)
    }
  }

  file = parseTSXFile(t, "/virtual/tables.tsx", "import fs from 'fs';\nfs = 1;\nclass A {\n  private b = 1;\n  c() { this.b = 2; }\n}\nconst d = <A e=\"f\" />;\n")
  tables := func(nodes *fileNodes) [4]int {
    ctx := &Context{
      File:     file,
      Checker:  new(shimchecker.Checker),
      fileMemo: &fileMemo{values: map[any]any{fileNodesKey{}: nodes}},
    }
    writes := 0
    if len(nodes.nodes) == 0 {
      writes = len(preferReadonlyWrittenFields(ctx))
    }
    return [4]int{len(securityWrittenBindings(ctx)), len(ctx.reactDeclaredNames()), len(collectSolidState(&Context{File: file, fileMemo: ctx.fileMemo}).jsxAttrs), writes}
  }
  if got, want := tables(newFileNodes(file)), [4]int{1, 3, 1, 0}; got != want {
    t.Errorf("the tables of the file hold %v, want %v", got, want)
  }
  if got := tables(&fileNodes{}); got != [4]int{} {
    t.Errorf("a table was built from another walk: %v", got)
  }

  file = parseTSFile(t, "/virtual/var.ts", "var a = 1;\nvar b = 2;\nuse(a, b);\nexport {};\n")
  memo := &fileMemo{}
  fixes := func() int {
    count := 0
    forEachFileNode(&Context{File: file}, shimast.KindVariableDeclarationList, func(node *shimast.Node) {
      for _, finding := range check("no-var", file, memo, node) {
        count += len(finding.Fix)
      }
    })
    return count
  }
  if got := fixes(); got != 2 {
    t.Errorf("no-var offers %d fixes, want 2", got)
  }
  memo.values[noVarNamesKey{}] = &noVarNames{}
  if got := fixes(); got != 0 {
    t.Errorf("no-var read the file again and offers %d fixes", got)
  }
}
