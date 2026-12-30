package ast

import (
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/parser"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// parseForTest parses text under name with the script kind its case needs.
func parseForTest(name, text string, kind core.ScriptKind) *SourceFile {
  return parser.ParseSourceFile(SourceFileParseOptions{
    FileName: tspath.RootedFilePathFromAbsolute(name),
    PathKey:  tspath.PathKey(name),
  }, text, kind)
}

// written returns the outermost node of kind the file spells as text.
func written(t *testing.T, file *SourceFile, kind Kind, text string) *Node {
  t.Helper()
  var found *Node
  var visit func(node *Node) bool
  visit = func(node *Node) bool {
    if node.Kind == kind && nodeSourceText(node) == text {
      found = node
      return true
    }
    return node.ForEachChild(visit)
  }
  visit(file.AsNode())
  if found == nil {
    t.Fatalf("no node of kind %v is written %q", kind, text)
  }
  return found
}
