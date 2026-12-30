package linthost

import (
  "encoding/json"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// TestFormatPrintWidthSelectsTheNodeToLayOut verifies which node the rule lays
// out and that it ignores a node it cannot read.
//
// The outermost node that can break owns everything inside it, so a nested one
// is not reported again. A node must come from the file of its context.
//
//  1. Ask for the ancestor of nodes with and without one that can break.
//  2. Ask for comments that no member owns in objects with and without them.
//  3. Format a wide call around a wide object and require one finding.
//  4. Check a missing context, node and file, and a node of a longer file.
//
// @evidence contracts/testing.md#behavioral-verification Findings are taken from the engine and from the rule's own entry point, including calls that an engine never makes.
// @evidence contracts/testing.md#independent-expectations The expected span is the written call, and each answer about ancestors and comments is authored by hand.
// @evidence contracts/testing.md#distinguishing-cases A comment marker inside a string is no comment, a parent that cannot break is passed over, and the foreign node is required to end beyond the text of its context.
// @evidence contracts/testing.md#execution-ownership The sources are parsed in this process, without a disk, checker or child process.
func TestFormatPrintWidthSelectsTheNodeToLayOut(t *testing.T) {
  if hasReflowAncestor(nil) {
    t.Error("no node has no ancestor")
  }
  node := &shimast.Node{Kind: shimast.KindIdentifier}
  if hasReflowAncestor(node) {
    t.Error("a node without a parent has no ancestor")
  }
  node.Parent = &shimast.Node{Kind: shimast.KindExpressionStatement}
  if hasReflowAncestor(node) {
    t.Error("a statement does not lay out its expression")
  }
  node.Parent.Parent = &shimast.Node{Kind: shimast.KindCallExpression}
  if !hasReflowAncestor(node) {
    t.Error("a call above a statement lays out everything inside it")
  }

  if hasNonChildComments(nil, parseTS(t, "source"), 0, 6) {
    t.Error("no node owns no comment")
  }
  for source, want := range map[string]bool{
    "const x = {};\n":                                false,
    "const x = { a: 1, b: 2 };\n":                    false,
    "const x = { a: 1, /* keep */ b: 2 };\n":         true,
    "const x = { text: \"/* not a comment */\" };\n": false,
  } {
    file := parseTS(t, source)
    object := firstNodeOfKind(t, file, shimast.KindObjectLiteralExpression)
    if got := hasNonChildComments(object, file, object.Pos(), object.End()); got != want {
      t.Errorf("%q: want %v, got %v", source, want, got)
    }
  }

  engine, err := newRuleSnapshotEngine("format/print-width", json.RawMessage(`{"printWidth":24}`))
  if err != nil {
    t.Fatal(err)
  }
  for call, want := range map[string]string{
    `process([1, 2, 3], "hello", "world")`:                          "process(\n  [1, 2, 3],\n  \"hello\",\n  \"world\",\n);\n",
    `process({ alpha: 1, bravo: 2, charlie: 3 }, "hello", "world")`: "process(\n  {\n    alpha: 1,\n    bravo: 2,\n    charlie: 3,\n  },\n  \"hello\",\n  \"world\",\n);\n",
  } {
    source := call + ";\n"
    findings := engine.Run([]*shimast.SourceFile{parseTS(t, source)}, nil)
    if len(findings) != 1 || findings[0].Pos != 0 || findings[0].End != len(call) {
      t.Errorf("%s: want one finding for the whole call, got %+v", call, findings)
      continue
    }
    if got := applySelectedTextEdits(source, selectTextEditGroups(source, findings, nil)); got != want {
      t.Errorf("%s: want %q, got %q", call, want, got)
    }
  }

  const short = "const x = 1;\n"
  file := parseTS(t, short)
  foreign := firstNodeOfKind(t, parseTS(t, "const y = { alpha: 1, bravo: 2, charlie: 3 };\n"), shimast.KindObjectLiteralExpression)
  if foreign.End() <= len(short) {
    t.Fatalf("the foreign node must end beyond the text: %d", foreign.End())
  }
  reported := 0
  context := func(file *shimast.SourceFile) *Context {
    return &Context{File: file, Severity: SeverityError, rule: formatPrintWidth{}, collect: func(*Finding) { reported++ }}
  }
  var rule formatPrintWidth
  rule.Check(nil, nil)
  rule.Check(context(file), nil)
  rule.Check(context(nil), file.AsNode())
  rule.Check(context(file), foreign)
  if reported != 0 {
    t.Errorf("nothing could be laid out, got %d findings", reported)
  }
}
