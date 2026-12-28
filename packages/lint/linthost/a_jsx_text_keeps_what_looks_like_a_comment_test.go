package linthost

import (
  "encoding/json"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/lint/rule/astutil"
)

// TestAJsxTextKeepsWhatLooksLikeAComment verifies where the public helpers and a
// finding place a node whose front only looks like trivia.
//
// The text of a JSX element holds no comments, and a doc comment is one. A
// helper that skips every comment in front of a node loses the whole text of
// both. A node the parser had to add has no token, and skipping sends it to the
// token behind.
//
//  1. Write a JSX text that begins like a line comment and one that begins like a
//     block comment behind a space, and read them with both helpers.
//  2. Report both through no-restricted-syntax.
//  3. Read a doc comment, the missing value of a declaration, and a node of
//     another file.
//
// @evidence contracts/testing.md#behavioral-verification NodeText, TokenRange and the range of a finding answer for parsed nodes, and a rule of the engine reports the same nodes.
// @evidence contracts/testing.md#independent-expectations The texts and offsets are counted by hand in the written sources. JSX renders the slashes, so they belong to the text.
// @evidence contracts/testing.md#distinguishing-cases One text begins at once and one behind a space, which is still dropped. The missing value stands two spaces before the semicolon, so an answer that moved to the next token differs from its own place.
// @evidence contracts/testing.md#execution-ownership The parser, the helpers and one rule run in this Go process on sources in memory.
func TestAJsxTextKeepsWhatLooksLikeAComment(t *testing.T) {
  const source = "const a = <a>// it's</a>;\nconst b = <b> /* c */ d </b>;\n"
  file := parseTSXFile(t, "/virtual/text.tsx", source)
  wants := []struct {
    text     string
    pos, end int
  }{
    {"// it's", 13, 20},
    {"/* c */ d", 40, 50},
  }
  var texts []*shimast.Node
  var visit func(*shimast.Node) bool
  visit = func(node *shimast.Node) bool {
    if node.Kind == shimast.KindJsxText {
      texts = append(texts, node)
    }
    return node.ForEachChild(visit)
  }
  file.AsNode().ForEachChild(visit)
  _, _, findings := runRuleFindingsSnapshotFile(t, "no-restricted-syntax", "main.tsx", source, json.RawMessage(`["JSXText"]`))
  if len(texts) != len(wants) || len(findings) != len(wants) {
    t.Fatalf("%d texts and %d findings, want %d", len(texts), len(findings), len(wants))
  }
  for index, want := range wants {
    if got := astutil.NodeText(file, texts[index]); got != want.text {
      t.Errorf("text %d: want %q, got %q", index, want.text, got)
    }
    if pos, end := astutil.TokenRange(file, texts[index]); pos != want.pos || end != want.end {
      t.Errorf("range of text %d: want %d..%d, got %d..%d", index, want.pos, want.end, pos, end)
    }
    if finding := findings[index]; finding.Pos != want.pos || finding.End != want.end {
      t.Errorf("finding on text %d: want %d..%d, got %d..%d", index, want.pos, want.end, finding.Pos, finding.End)
    }
  }

  documented := parseTSFile(t, "/virtual/documented.ts", "/** Doc. */\nconst a = 1;\n")
  comment := documented.Statements.Nodes[0].JSDoc(documented)[0]
  if got := astutil.NodeText(documented, comment); got != "/** Doc. */" {
    t.Errorf("the doc comment reads %q", got)
  }

  incomplete := parseTSFile(t, "/virtual/incomplete.ts", "const a =  ;\n")
  value := incomplete.Statements.Nodes[0].AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0].Initializer()
  if got := astutil.NodeText(incomplete, value); got != "" {
    t.Errorf("the missing value reads %q", got)
  }
  if pos, end := astutil.TokenRange(incomplete, value); pos != 9 || end != 9 {
    t.Errorf("range of the missing value: want 9..9, got %d..%d", pos, end)
  }
  ctx := &Context{File: incomplete}
  if pos, end := ctx.nodeFindingRange(value); pos != 9 || end != 10 {
    t.Errorf("finding on the missing value: want 9..10, got %d..%d", pos, end)
  }
  if pos, end := ctx.nodeFindingRange(texts[1]); pos != 13 || end != 13 {
    t.Errorf("finding on a node of a longer file: want 13..13, got %d..%d", pos, end)
  }
}
