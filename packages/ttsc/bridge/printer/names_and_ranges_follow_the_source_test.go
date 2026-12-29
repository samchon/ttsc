package printer

import (
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/parser"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// TestNamesAndRangesFollowTheSource verifies the bridged printer helpers build
// an entity name from a property chain and compare lines by the first token.
//
// A node's range begins where the previous one ended. A comparison of the raw
// positions would put a statement on the line of the statement before it.
//
//  1. Turn `alpha.beta.gamma` into a qualified name made of new nodes.
//  2. Compare statements that share a line and ones that do not.
//
// @evidence contracts/testing.md#behavioral-verification Calls both bridged helpers on nodes the compiler's parser produced.
// @evidence contracts/testing.md#independent-expectations The three names and the line of each statement are written in the source text.
// @evidence contracts/testing.md#distinguishing-cases The second statement starts on the first line by its raw range and two lines below by its token.
// @evidence contracts/testing.md#execution-ownership In-package Go unit that parses one string in memory.
func TestNamesAndRangesFollowTheSource(t *testing.T) {
  file := parser.ParseSourceFile(ast.SourceFileParseOptions{
    FileName: tspath.RootedFilePathFromAbsolute("/main.ts"), PathKey: "/main.ts",
  }, "alpha.beta.gamma;\n\n/* note */ second; third;\n", core.ScriptKindTS)
  statements := file.Statements.Nodes

  chain := statements[0].Expression()
  outer := CreateEntityNameFromExpression(ast.NewNodeFactory(ast.NodeFactoryHooks{}), chain).AsQualifiedName()
  inner := outer.Left.AsQualifiedName()
  if inner.Left.Text() != "alpha" || inner.Right.Text() != "beta" || outer.Right.Text() != "gamma" {
    t.Errorf("the chain became %s.%s.%s", inner.Left.Text(), inner.Right.Text(), outer.Right.Text())
  }
  if outer.Right == chain.Name() {
    t.Error("the entity name shares a node with the expression")
  }

  if RangeStartPositionsAreOnSameLine(statements[0].Loc, statements[1].Loc, file) || !RangeStartPositionsAreOnSameLine(statements[1].Loc, statements[2].Loc, file) {
    t.Error("statements were not compared by the line of their first token")
  }
}
