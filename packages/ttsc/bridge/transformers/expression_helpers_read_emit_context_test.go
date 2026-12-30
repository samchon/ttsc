package transformers

import (
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/parser"
  "github.com/microsoft/TypeScript/tsc/internal/printer"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// TestExpressionHelpersReadEmitContext verifies the bridged transformer helpers
// answer from the emit context and the syntax they are given.
//
// Every helper is one forwarding call. The three name predicates share one
// signature, so exchanged targets still compile and rename a wrong identifier.
//
//  1. Mark one name per emit flag and require each predicate to accept its own.
//  2. Turn binding patterns and a declaration into assignments.
//  3. Judge references and expressions that may be copied or inlined.
//  4. Find the super call of a constructor through a try block.
//
// @evidence contracts/testing.md#behavioral-verification Calls each bridged helper with a real emit context and nodes the compiler's parser produced.
// @evidence contracts/testing.md#independent-expectations Node kinds, retained node pointers, verdicts and the statement path are written in the case.
// @evidence contracts/testing.md#distinguishing-cases Each flag beside the two others, array beside object patterns, a declared beside a read name and an identifier beside literals separate neighbouring helpers.
// @evidence contracts/testing.md#execution-ownership In-package Go unit that parses one string in memory.
func TestExpressionHelpersReadEmitContext(t *testing.T) {
  context := printer.NewEmitContext()
  helper, local, exported, plain := context.Factory.NewIdentifier("helper"), context.Factory.NewIdentifier("local"), context.Factory.NewIdentifier("exported"), context.Factory.NewIdentifier("plain")
  context.SetEmitFlags(helper, printer.EFHelperName)
  context.SetEmitFlags(local, printer.EFLocalName)
  context.SetEmitFlags(exported, printer.EFExportName)
  generated := context.Factory.NewUniqueName("generated")
  names := []*ast.Node{helper, local, exported, generated, plain}
  for index, holds := range []func(*printer.EmitContext, *ast.Node) bool{IsHelperName, IsLocalName, IsExportName, IsGeneratedIdentifier} {
    for position, name := range names {
      if got := holds(context, name); got != (index == position) {
        t.Errorf("predicate %d of name %q: %v", index, name.Text(), got)
      }
    }
  }

  file := parser.ParseSourceFile(ast.SourceFileParseOptions{
    FileName: tspath.RootedFilePathFromAbsolute("/main.ts"), PathKey: "/main.ts",
  }, `const [a, , b = 1, ...c] = list;
const { d, e: f = 2, ...g } = record;
let bare;
'text'; 1; true; name; name.member;
class Derived extends Base {
  constructor() {
    first();
    second();
    try { third(); (super()); } finally {}
  }
}
`, core.ScriptKindTS)
  statements := file.Statements.Nodes
  declaration := func(index int) *ast.Node {
    return statements[index].AsVariableStatement().DeclarationList.AsVariableDeclarationList().Declarations.Nodes[0]
  }
  kinds := func(nodes []*ast.Node) []ast.Kind {
    out := make([]ast.Kind, 0, len(nodes))
    for _, node := range nodes {
      out = append(out, node.Kind)
    }
    return out
  }
  list, record := declaration(0), declaration(1)
  array := ConvertBindingPatternToAssignmentPattern(context, list.Name().AsBindingPattern())
  if got, want := kinds(array.AsArrayLiteralExpression().Elements.Nodes), []ast.Kind{ast.KindIdentifier, ast.KindOmittedExpression, ast.KindBinaryExpression, ast.KindSpreadElement}; !slices.Equal(got, want) || context.Original(array) != list.Name() {
    t.Errorf("array pattern became %v, want %v", got, want)
  }
  assignment := ConvertVariableDeclarationToAssignmentExpression(context, record.AsVariableDeclaration()).AsBinaryExpression()
  if got, want := kinds(assignment.Left.AsObjectLiteralExpression().Properties.Nodes), []ast.Kind{ast.KindShorthandPropertyAssignment, ast.KindPropertyAssignment, ast.KindSpreadAssignment}; !slices.Equal(got, want) || assignment.OperatorToken.Kind != ast.KindEqualsToken || assignment.Right != record.Initializer() {
    t.Errorf("object declaration assigns %v, want %v", got, want)
  }
  if got := ConvertVariableDeclarationToAssignmentExpression(context, declaration(2).AsVariableDeclaration()); got != nil {
    t.Errorf("a bare declaration became %v", got.Kind)
  }

  if IsIdentifierReference(declaration(2).Name(), declaration(2)) || !IsIdentifierReference(record.Initializer(), record) {
    t.Error("a declared name was not told from a read one")
  }
  for index, want := range [][2]bool{{true, true}, {true, true}, {true, true}, {true, false}, {false, false}} {
    expression := statements[3+index].Expression()
    if got := [2]bool{IsSimpleCopiableExpression(expression), IsSimpleInlineableExpression(expression)}; got != want {
      t.Errorf("expression %d is copiable and inlineable %v, want %v", index, got, want)
    }
  }

  body := statements[8].Members()[0].Body().Statements()
  if got := FindSuperStatementIndexPath(body, 0); !slices.Equal(got, []int{2, 1}) {
    t.Errorf("path to super %v, want [2 1]", got)
  }
  if got := FindSuperStatementIndexPath(body, 3); len(got) != 0 {
    t.Errorf("path to super after the try %v", got)
  }
  guarded := body[2].AsTryStatement().TryBlock.Statements()
  if got := GetSuperCallFromStatement(guarded[1]); got == nil || !ast.IsSuperCall(got) || GetSuperCallFromStatement(guarded[0]) != nil {
    t.Errorf("super call %v", got)
  }
}
