package driver_test

import (
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
  "github.com/microsoft/typescript-go/shim/tsoptions"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestBridgeSyntaxHelpersReadRealNodes verifies the hand-written bridge helpers
// answer from the syntax they are given: a node's text, the keyword of a
// declaration, the parent of a spliced node, a regular expression's validity
// and the options a command line spelled out.
//
// The compiler's own text accessor panics for a qualified name, and a wrong
// parent or a lost explicit null surfaces only as wrong output of a consumer.
//
//  1. Spell factory-built names, including empty, absent and 2,001 components.
//  2. Parse declarations and read each keyword and each initializer's text.
//  3. Link parents with and without overwriting the ones already set.
//  4. Judge regular expression literals and wrap parsed command lines.
//
// @evidence contracts/testing.md#behavioral-verification Calls every helper through its public shim with factory nodes, a parsed source and parsed arguments and asserts the returned value or parent.
// @evidence contracts/testing.md#independent-expectations Spellings, keywords, retained node pointers and literal verdicts are written in the case; none comes from another helper.
// @evidence contracts/testing.md#distinguishing-cases Empty beside absent components, all four declaration keywords, kept beside overwritten parents, one defect per invalid expression and an explicit null beside no option separate the rules.
// @evidence contracts/testing.md#execution-ownership One Go unit over memory; it opens no file and starts no process.
func TestBridgeSyntaxHelpersReadRealNodes(t *testing.T) {
  factory := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
  name := func(text string) *shimast.Node { return factory.NewIdentifier(text) }
  join := func(left, right *shimast.Node) *shimast.Node { return factory.NewQualifiedName(left, right) }
  deep := name("X")
  for range 1999 {
    deep = join(deep, name("X"))
  }
  for _, spelling := range []struct {
    label string
    node  *shimast.Node
    want  string
  }{
    {"no node", nil, ""},
    {"a name", name("Foo"), "Foo"},
    {"an empty name", name(""), ""},
    {"one hop", join(name("Foo"), name("Bar")), "Foo.Bar"},
    {"two hops", join(join(name("A"), name("B")), name("C")), "A.B.C"},
    {"2,001 components", join(deep, name("Tail")), strings.Repeat("X.", 2000) + "Tail"},
    {"empty left", join(name(""), name("Inner")), "Inner"},
    {"empty right", join(name("Outer"), name("")), "Outer"},
    {"both empty", join(name(""), name("")), ""},
    {"empty between", join(join(join(name("Outer"), name("")), name("Inner")), name("")), "Outer.Inner"},
    {"absent left", join(nil, name("Inner")), "Inner"},
    {"absent right", join(name("Outer"), nil), "Outer"},
    {"both absent", join(nil, nil), ""},
    {"a statement outside any source", factory.NewEmptyStatement(), ""},
  } {
    if got := shimast.NodeText(spelling.node); got != spelling.want {
      t.Errorf("%s: %q, want %q", spelling.label, got, spelling.want)
    }
  }

  file := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: "/declarations.ts"},
    "let a =  1 + 2 , b = 'text';\nconst c = `whole`;\nvar d = /x/g;\nusing e = a ? b : c;\n",
    shimcore.ScriptKindTS,
  )
  shimast.SetParentInChildren(file.AsNode())
  type declaration struct {
    let, constant, variable bool
    text                    string
  }
  found := map[string]declaration{}
  var visit func(node *shimast.Node) bool
  visit = func(node *shimast.Node) bool {
    if node.Kind == shimast.KindVariableDeclaration {
      found[node.Name().Text()] = declaration{
        shimast.IsLet(node), shimast.IsConst(node), shimast.IsVar(node), shimast.NodeText(node.Initializer()),
      }
    }
    return node.ForEachChild(visit)
  }
  visit(file.AsNode())
  for label, want := range map[string]declaration{
    "a": {let: true, text: "1 + 2"},
    "b": {let: true, text: "text"},
    "c": {constant: true, text: "whole"},
    "d": {variable: true, text: "/x/g"},
    "e": {text: "a ? b : c"},
  } {
    if got, present := found[label]; !present || got != want {
      t.Errorf("declaration %s: %+v (found=%v), want %+v", label, got, present, want)
    }
  }

  original, left, right, last := name("Original"), name("A"), name("B"), name("C")
  inner := join(left, right)
  outer := join(inner, last)
  inner.Parent = original
  shimast.SetParentInChildrenUnset(outer)
  if inner.Parent != original || left.Parent != inner || right.Parent != inner || last.Parent != outer {
    t.Error("wiring only the unset parents changed a kept parent or missed a node below it")
  }
  shimast.SetParentInChildren(outer)
  if inner.Parent != outer || left.Parent != inner || last.Parent != outer {
    t.Error("overwriting parents kept the original one")
  }

  for text, want := range map[string]bool{
    "/a/": true, "/a/gi": true, "/=a/": true, " /a/": true, `/\p{L}/u`: true, `/[\w--\d]/v`: true,
    "": false, "a": false, "/a": false, "/a/ ": false, "/a/;": false, "// a": false,
    "/(/": false, "/a/gg": false, "/a/uv": false, "/a/k": false, `/\p{Nothing}/u`: false,
  } {
    if got := shimscanner.IsValidRegularExpressionLiteral(text); got != want {
      t.Errorf("regular expression %q: %v, want %v", text, got, want)
    }
  }

  for _, absent := range []*tsoptions.ParsedCommandLine{nil, {}} {
    if raw := tsoptions.CommandLineRawOptions(absent); raw != nil {
      t.Errorf("a command line without options was wrapped: %v", raw)
    }
  }
  raw := tsoptions.CommandLineRawOptions(tsoptions.ParseCommandLineAt([]string{"--declarationDir", "null", "--strict"}, driver.DefaultFS(), "/project"))
  if raw == nil || raw.Size() != 1 {
    t.Fatalf("parsed options were not wrapped once: %v", raw)
  }
  wrapped, _ := raw.Get("compilerOptions")
  options, ok := wrapped.(interface {
    Get(key string) (any, bool)
    Size() int
  })
  if !ok {
    t.Fatalf("compilerOptions holds %T", wrapped)
  }
  reset, spelled := options.Get("declarationDir")
  strict, _ := options.Get("strict")
  if _, outDir := options.Get("outDir"); !spelled || reset != nil || strict != true || outDir || options.Size() != 2 {
    t.Errorf("declarationDir=%v (spelled=%v), strict=%v, outDir spelled=%v, %d options", reset, spelled, strict, outDir, options.Size())
  }
}
