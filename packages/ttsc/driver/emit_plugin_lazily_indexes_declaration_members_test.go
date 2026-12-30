package driver

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestEmitPluginLazilyIndexesDeclarationMembers verifies originalMemberIndex
// indexes non-declaration files upfront while deferring declaration files until
// queried and rejecting synthesized member accesses.
//
// Programs with large dependency graphs contain thousands of declaration files
// that JavaScript emit rarely queries via GetConstantValue. Deferring their
// AST walks avoids upfront traversal without rejecting genuine declaration-file
// member expressions or admitting synthesized plugin nodes.
//
//  1. Parse one non-declaration file and one declaration file, each containing a property access expression.
//  2. Build originalMemberIndex and assert the non-declaration member is present while the declaration file is not yet indexed.
//  3. Query the declaration-file member to verify lazy indexing admits it once, and verify a member of a declaration file outside the index and a synthesized property access are rejected.
//
// @evidence contracts/testing.md#behavioral-verification originalMemberIndex admits original non-declaration and lazily queried declaration property accesses while keeping declaration files unwalked until queried and rejecting a foreign and a synthesized node.
// @evidence contracts/testing.md#independent-expectations Expected booleans and indexedDecls counts come from the parsed ASTs and one synthesized factory node constructed directly in the test.
// @evidence contracts/testing.md#distinguishing-cases Separate checks for an eager .ts node, an unindexed-then-queried .d.ts node, one of a file the index does not hold, and a synthesized node distinguish upfront indexing, lazy .d.ts indexing, and rejection. A member removed after its file was indexed shows a second walk.
// @evidence contracts/testing.md#execution-ownership TestEmitPluginLazilyIndexesDeclarationMembers is a selectable native Go unit entry. It parses three in-memory ASTs and calls newOriginalMemberIndex in-process without disk I/O or external processes.
func TestEmitPluginLazilyIndexesDeclarationMembers(t *testing.T) {
  tsFile := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute("/project/src/main.ts")},
    "export const x = Foo.Bar;\n",
    shimcore.ScriptKindTS,
  )
  shimast.SetParentInChildrenUnset(tsFile.AsNode())

  dtsFile := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute("/project/types/lib.d.ts")},
    "export declare enum E { A = 1, B = E.A }\n",
    shimcore.ScriptKindTS,
  )
  shimast.SetParentInChildrenUnset(dtsFile.AsNode())
  foreignFile := shimparser.ParseSourceFile(
    shimast.SourceFileParseOptions{FileName: shimtspath.RootedFilePathFromAbsolute("/project/types/other.d.ts")},
    "export declare const other: number;\n",
    shimcore.ScriptKindTS,
  )
  if !dtsFile.IsDeclarationFile || !foreignFile.IsDeclarationFile {
    t.Fatal("expected lib.d.ts and other.d.ts to parse as declaration files")
  }

  findPropertyAccess := func(root *shimast.Node) *shimast.Node {
    var found *shimast.Node
    var visit func(*shimast.Node) bool
    visit = func(node *shimast.Node) bool {
      if node == nil || found != nil {
        return false
      }
      if node.Kind == shimast.KindPropertyAccessExpression {
        found = node
        return true
      }
      node.ForEachChild(visit)
      return false
    }
    visit(root)
    return found
  }

  tsMember := findPropertyAccess(tsFile.AsNode())
  dtsMember := findPropertyAccess(dtsFile.AsNode())
  if tsMember == nil || dtsMember == nil {
    t.Fatalf("expected property access nodes in both files: ts=%v dts=%v", tsMember, dtsMember)
  }

  index := newOriginalMemberIndex([]*shimast.SourceFile{tsFile, dtsFile})
  if !index.contains(tsMember) {
    t.Fatal("expected non-declaration member to be indexed upfront")
  }
  if len(index.indexedDecls) != 0 {
    t.Fatalf("expected declaration files to remain unindexed before query, got %d", len(index.indexedDecls))
  }

  if !index.contains(dtsMember) {
    t.Fatal("expected declaration-file member to be admitted via lazy indexing")
  }
  if len(index.indexedDecls) != 1 {
    t.Fatalf("expected exactly 1 lazily indexed declaration file, got %d", len(index.indexedDecls))
  }
  // A second walk would bring the member back.
  delete(index.members, dtsMember)
  if index.contains(dtsMember) {
    t.Error("an indexed declaration file was walked again")
  }
  if other := newOriginalMemberIndex([]*shimast.SourceFile{tsFile, foreignFile}); other.contains(dtsMember) || len(other.indexedDecls) != 0 {
    t.Errorf("a declaration file outside the Program was indexed: %d files", len(other.indexedDecls))
  }

  var none *originalMemberIndex
  if none.contains(tsMember) || index.contains(nil) {
    t.Error("a missing index or node named an original member")
  }
  if sources := newOriginalMemberIndex([]*shimast.SourceFile{tsFile}); sources.contains(dtsMember) || !sources.contains(tsMember) {
    t.Error("an index without declaration files must know its own sources alone")
  }

  ec := shimprinter.NewEmitContext()
  synthetic := ec.Factory.NewPropertyAccessExpression(
    ec.Factory.NewIdentifier("Foo"),
    nil,
    ec.Factory.NewIdentifier("Bar"),
    shimast.NodeFlagsNone,
  )
  if index.contains(synthetic) {
    t.Fatal("expected synthesized property access node to be rejected")
  }
}
