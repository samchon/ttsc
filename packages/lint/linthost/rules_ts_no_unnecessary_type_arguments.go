// typescript/no-unnecessary-type-arguments: when a generic's explicit
// type argument matches the corresponding parameter's declared default,
// the argument is just restating the default. Dropping it leaves the
// identical type because TypeScript would substitute the default
// anyway. typescript-eslint:
// https://typescript-eslint.io/rules/no-unnecessary-type-arguments/
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// noUnnecessaryTypeArguments compares explicit arguments in type references,
// heritage, calls, tagged templates, JSX elements and construction against
// their owning generic's defaults.
// Function and class value instantiations retain their specialization arguments.
// The checker resolves aliases and selects callable signatures; the AST alone
// does not identify which declaration owns the argument list.
//
// The rule reports the rightmost run of arguments that equal their
// defaults: a trailing default-equal arg can be dropped without
// affecting the leftmost positional args. Once a non-equal arg appears
// scanning from the right, every argument to its left must stay
// explicit even when it equals its own default — TypeScript can only
// omit a contiguous suffix.
type noUnnecessaryTypeArguments struct{}

func (noUnnecessaryTypeArguments) Name() string {
  return "typescript/no-unnecessary-type-arguments"
}
func (noUnnecessaryTypeArguments) NeedsTypeChecker() bool {
  return true
}
func (noUnnecessaryTypeArguments) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindTypeReference,
    shimast.KindExpressionWithTypeArguments,
    shimast.KindCallExpression,
    shimast.KindNewExpression,
    shimast.KindTaggedTemplateExpression,
    shimast.KindJsxOpeningElement,
    shimast.KindJsxSelfClosingElement,
  }
}
func (noUnnecessaryTypeArguments) Check(ctx *Context, node *shimast.Node) {
  args, nameNode := noUnnecessaryTypeArgumentsExtract(node)
  if len(args) == 0 {
    return
  }
  params := noUnnecessaryTypeArgumentsResolveParameters(ctx, node, nameNode)
  // Walk from the right: report contiguous trailing args that equal
  // their declared defaults. Stop at the first mismatch — only the
  // suffix is droppable.
  for i := min(len(args), len(params)) - 1; i >= 0; i-- {
    defaultNode := params[i].AsTypeParameterDeclaration().DefaultType
    if defaultNode == nil {
      break
    }
    argNode := args[i]
    argType := ctx.Checker.GetTypeFromTypeNode(argNode)
    defaultType := ctx.Checker.GetTypeFromTypeNode(defaultNode)
    if !ctx.Checker.IsTypeAssignableTo(argType, defaultType) {
      break
    }
    if !ctx.Checker.IsTypeAssignableTo(defaultType, argType) {
      break
    }
    // Assignability both ways holds for different types as well: `any` and
    // everything, `{}` and `{ a?: string }`. The printed type tells them apart.
    if argType != defaultType && ctx.Checker.TypeToString(argType) != ctx.Checker.TypeToString(defaultType) {
      break
    }
    ctx.Report(argNode, "This type argument equals the declared default — drop it.")
  }
}

// noUnnecessaryTypeArgumentsExtract returns the explicit type-argument
// nodes and the identifier-or-property-access naming the generic the
// arguments apply to. It returns no arguments when the node carries none
// that a default could replace.
func noUnnecessaryTypeArgumentsExtract(node *shimast.Node) ([]*shimast.Node, *shimast.Node) {
  switch node.Kind {
  case shimast.KindTypeReference:
    return node.TypeArguments(), node.AsTypeReferenceNode().TypeName
  case shimast.KindExpressionWithTypeArguments:
    // A value instantiation such as make<string> specializes a generic value.
    // Removing its arguments changes that value's callable/constructable type.
    // Heritage is the expression-shaped position whose omitted arguments may
    // instead be supplied by the declaration's defaults.
    if node.Parent.Kind != shimast.KindHeritageClause {
      return nil, nil
    }
  case shimast.KindTaggedTemplateExpression:
    return node.TypeArguments(), node.AsTaggedTemplateExpression().Tag
  case shimast.KindJsxOpeningElement, shimast.KindJsxSelfClosingElement:
    return node.TypeArguments(), node.TagName()
  }
  return node.TypeArguments(), node.Expression()
}

// noUnnecessaryTypeArgumentsResolveParameters uses the selected signature for
// everything that calls, and the aliased type declaration for references and
// heritage. New expressions may inherit their generic parameters from the
// constructed class rather than its constructor declaration. Missing or
// unresolved declarations leave no default against which the rule can compare.
func noUnnecessaryTypeArgumentsResolveParameters(ctx *Context, node, nameNode *shimast.Node) []*shimast.Node {
  switch node.Kind {
  case shimast.KindCallExpression, shimast.KindNewExpression, shimast.KindTaggedTemplateExpression,
    shimast.KindJsxOpeningElement, shimast.KindJsxSelfClosingElement:
    if signature := ctx.Checker.GetResolvedSignature(node); signature != nil {
      if params := noUnnecessaryTypeArgumentsOfSignature(signature.Declaration()); len(params) != 0 {
        return params
      }
    }
    if node.Kind != shimast.KindNewExpression {
      return nil
    }
  }
  target := nameNode
  // For property accesses (`a.b.Foo<T>`) the symbol-bearing identifier
  // is the rightmost name, not the dotted root.
  switch target.Kind {
  case shimast.KindPropertyAccessExpression:
    target = target.Name()
  case shimast.KindQualifiedName:
    target = target.AsQualifiedName().Right
  }
  symbol := ctx.Checker.GetSymbolAtLocation(target)
  if symbol != nil && shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsAlias != 0 {
    symbol = ctx.Checker.GetAliasedSymbol(symbol)
  }
  if symbol == nil {
    return nil
  }
  for _, decl := range shimast.SymbolDeclarationsOf(symbol) {
    switch decl.Kind {
    case shimast.KindClassDeclaration, shimast.KindClassExpression,
      shimast.KindInterfaceDeclaration, shimast.KindTypeAliasDeclaration:
      if list := decl.TypeParameters(); len(list) != 0 {
        return list
      }
    }
  }
  return nil
}

// noUnnecessaryTypeArgumentsOfSignature returns the type parameters that the
// declaration of a selected signature writes. The compiler makes some signatures
// without a declaration, and gives the implicit constructor its class.
func noUnnecessaryTypeArgumentsOfSignature(decl *shimast.Node) []*shimast.Node {
  if decl == nil {
    return nil
  }
  switch decl.Kind {
  case shimast.KindClassDeclaration, shimast.KindClassExpression:
    return decl.TypeParameters()
  }
  if function := decl.FunctionLikeData(); function != nil && function.TypeParameters != nil {
    return function.TypeParameters.Nodes
  }
  return nil
}

func init() {
  Register(noUnnecessaryTypeArguments{})
}
