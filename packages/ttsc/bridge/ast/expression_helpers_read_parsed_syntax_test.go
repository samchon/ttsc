package ast

import (
  "slices"
  "testing"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/core"
)

// TestExpressionHelpersReadParsedSyntax verifies the bridged expression, type
// and JSX helpers answer with the node the parsed source names.
//
// Every helper is one forwarding call. Two of them with exchanged targets or
// arguments still compile, and a plugin would then rewrite the wrong node.
//
//  1. Walk down operands, assignments, optional chains and wrappers.
//  2. Walk up parentheses of a value and of a type.
//  3. Read declarations from names, annotations, precedences and rest elements.
//  4. Filter JSX children and compare tag names.
//
// @evidence contracts/testing.md#behavioral-verification Calls each bridged helper on nodes the compiler's parser produced and asserts the returned node or verdict.
// @evidence contracts/testing.md#independent-expectations Expected nodes are found by their kind and authored spelling, not through a helper under test.
// @evidence contracts/testing.md#distinguishing-cases Both call policies, the root and a later link of one chain, one wrapper with and without its kind, and equal beside different tag names separate neighbouring helpers.
// @evidence contracts/testing.md#execution-ownership In-package Go unit that parses three strings in memory.
func TestExpressionHelpersReadParsedSyntax(t *testing.T) {
  file := parseForTest("/expressions.ts", `f(x).y + 1 ? p : q;
one = two = three();
o?.p.q;
(<T>v)!;
((w));
type Wrapped = ((string));
type Union = A | B;
type Rest = Array<C>;
type Open = D extends infer U ? U : never;
type Bound = D extends infer V extends E ? V : never;
const annotated: number = 1;
const plain = { ["computed"]: 2 };
function answer(): boolean { return true; }
type Elements = F[];
`, core.ScriptKindTS)
  at := func(kind Kind, text string) *Node { return written(t, file, kind, text) }

  choice := at(innerast.KindConditionalExpression, "f(x).y + 1 ? p : q")
  call := at(innerast.KindCallExpression, "f(x)")
  chain := at(innerast.KindPropertyAccessExpression, "o?.p.q")
  root := at(innerast.KindPropertyAccessExpression, "o?.p")
  asserted := at(innerast.KindNonNullExpression, "(<T>v)!")
  wrapped := at(innerast.KindParenthesizedExpression, "(<T>v)")
  assertion := at(innerast.KindTypeAssertionExpression, "<T>v")
  outerParentheses, innerParentheses := at(innerast.KindParenthesizedExpression, "((w))"), at(innerast.KindParenthesizedExpression, "(w)")
  innerType := at(innerast.KindParenthesizedType, "(string)")
  annotated := at(innerast.KindVariableDeclaration, "annotated: number = 1")
  factory := NewNodeFactory(NodeFactoryHooks{})
  emitted := factory.NewPartiallyEmittedExpression(factory.NewPartiallyEmittedExpression(call))
  for label, pair := range map[string][2]*Node{
    "the leftmost operand":                    {GetLeftmostExpression(choice, false), at(innerast.KindIdentifier, "f")},
    "the leftmost call":                       {GetLeftmostExpression(choice, true), call},
    "the callee the last assignment calls":    {GetInitializerOfBinaryExpression(at(innerast.KindBinaryExpression, "one = two = three()").AsBinaryExpression()), at(innerast.KindIdentifier, "three")},
    "below an assertion and its parentheses":  {SkipOuterExpressions(asserted, innerast.OEKNonNullAssertions|innerast.OEKParentheses), assertion},
    "an assertion nobody asked to skip":       {SkipOuterExpressions(asserted, innerast.OEKParentheses), asserted},
    "below parentheses":                       {SkipParentheses(outerParentheses), at(innerast.KindIdentifier, "w")},
    "below partially emitted expressions":     {SkipPartiallyEmittedExpressions(emitted), call},
    "above parentheses":                       {WalkUpParenthesizedExpressions(innerParentheses), at(innerast.KindExpressionStatement, "((w));")},
    "above parentheses of a type":             {WalkUpParenthesizedTypes(innerType), at(innerast.KindTypeAliasDeclaration, "type Wrapped = ((string));")},
    "the declaration a name belongs to":       {GetDeclarationFromName(at(innerast.KindIdentifier, "annotated")), annotated},
    "the property a computed text belongs to": {GetDeclarationFromName(at(innerast.KindStringLiteral, `"computed"`)), at(innerast.KindPropertyAssignment, `["computed"]: 2`)},
    "a name that declares nothing":            {GetDeclarationFromName(at(innerast.KindIdentifier, "w")), nil},
    "the annotation of a variable":            {GetTypeAnnotationNode(annotated), at(innerast.KindNumberKeyword, "number")},
    "the annotation of a function":            {GetTypeAnnotationNode(at(innerast.KindFunctionDeclaration, "function answer(): boolean { return true; }")), at(innerast.KindBooleanKeyword, "boolean")},
    "no annotation":                           {GetTypeAnnotationNode(call), nil},
    "the element of an array type":            {GetRestParameterElementType(at(innerast.KindArrayType, "F[]")), at(innerast.KindTypeReference, "F")},
    "the element of an array reference":       {GetRestParameterElementType(at(innerast.KindTypeReference, "Array<C>")), at(innerast.KindTypeReference, "C")},
    "no element":                              {GetRestParameterElementType(at(innerast.KindUnionType, "A | B")), nil},
  } {
    if pair[0] != pair[1] {
      t.Errorf("%s: got %s, want %s", label, describe(pair[0]), describe(pair[1]))
    }
  }
  for label, verdict := range map[string][2]bool{
    "the question dot starts a chain":      {IsOptionalChainRoot(root), true},
    "a later link starts none":             {IsOptionalChainRoot(chain), false},
    "the last link is outermost":           {IsOutermostOptionalChain(chain), true},
    "a link inside the chain is not":       {IsOutermostOptionalChain(root), false},
    "parentheses are outer when asked for": {IsOuterExpression(wrapped, innerast.OEKParentheses), true},
    "parentheses are not an assertion":     {IsOuterExpression(wrapped, innerast.OEKAssertions), false},
  } {
    if verdict[0] != verdict[1] {
      t.Errorf("%s: %v", label, verdict[0])
    }
  }
  for label, precedence := range map[string][2]TypePrecedence{
    "a union":                        {GetTypeNodePrecedence(at(innerast.KindUnionType, "A | B")), innerast.TypePrecedenceUnion},
    "an array":                       {GetTypeNodePrecedence(at(innerast.KindArrayType, "F[]")), innerast.TypePrecedencePostfix},
    "an inference":                   {GetTypeNodePrecedence(at(innerast.KindInferType, "infer U")), innerast.TypePrecedenceTypeOperator},
    "an inference with a constraint": {GetTypeNodePrecedence(at(innerast.KindInferType, "infer V extends E")), innerast.TypePrecedenceFunction},
  } {
    if precedence[0] != precedence[1] {
      t.Errorf("precedence of %s: %v, want %v", label, precedence[0], precedence[1])
    }
  }

  markup := parseForTest("/markup.tsx", "x = <a.b>\n  {/* note */}{value}<i/>text</a.b>;\ny = <a.c/>;\nz = <n:t/>;\n", core.ScriptKindTSX)
  element := written(t, markup, innerast.KindJsxElement, "<a.b>\n  {/* note */}{value}<i/>text</a.b>").AsJsxElement()
  var children []string
  for _, child := range GetSemanticJsxChildren(element.Children.Nodes) {
    children = append(children, nodeSourceText(child))
  }
  if want := []string{"{value}", "<i/>", "text"}; !slices.Equal(children, want) || len(element.Children.Nodes) != 5 {
    t.Errorf("children %q of %d, want %q of 5", children, len(element.Children.Nodes), want)
  }
  opening, closing := element.OpeningElement.TagName(), element.ClosingElement.TagName()
  other := written(t, markup, innerast.KindJsxSelfClosingElement, "<a.c/>").TagName()
  namespaced := written(t, markup, innerast.KindJsxSelfClosingElement, "<n:t/>").TagName()
  if !TagNamesAreEquivalent(opening, closing) || TagNamesAreEquivalent(opening, other) || TagNamesAreEquivalent(opening, namespaced) || !TagNamesAreEquivalent(namespaced, namespaced) {
    t.Error("tag names were not compared by their spelling")
  }
}

// describe names a node in a failure message.
func describe(node *Node) string {
  if node == nil {
    return "no node"
  }
  return node.Kind.String() + " " + nodeSourceText(node)
}
