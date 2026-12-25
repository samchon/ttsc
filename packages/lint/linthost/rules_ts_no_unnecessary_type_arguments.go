// typescript/no-unnecessary-type-arguments: when a generic's explicit
// type argument matches the corresponding parameter's declared default,
// the argument is just restating the default. Dropping it leaves the
// identical type because TypeScript would substitute the default
// anyway. typescript-eslint:
// https://typescript-eslint.io/rules/no-unnecessary-type-arguments/
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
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
  args := node.TypeArguments()
  if len(args) == 0 {
    return
  }
  params := noUnnecessaryTypeArgumentsResolveParameters(ctx, node)
  // Walk from the right: report contiguous trailing args that equal
  // their declared defaults. Stop at the first mismatch — only the
  // suffix is droppable.
  for i := min(len(args), len(params)) - 1; i >= 0; i-- {
    defaultNode := typeParameterDefault(ctx, params[i])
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

// typeParameterDefault returns the default of a type parameter. A class and the
// interfaces merged with it declare the same parameters, and only one of them
// has to write the default.
func typeParameterDefault(ctx *Context, parameter *shimast.Node) *shimast.Node {
  if symbol := ctx.Checker.GetSymbolAtLocation(parameter.Name()); symbol != nil {
    for _, declaration := range shimast.SymbolDeclarationsOf(symbol) {
      if declaration.Kind != shimast.KindTypeParameter {
        continue
      }
      if defaultNode := declaration.AsTypeParameterDeclaration().DefaultType; defaultNode != nil {
        return defaultNode
      }
    }
  }
  return parameter.AsTypeParameterDeclaration().DefaultType
}

// noUnnecessaryTypeArgumentsResolveParameters uses the selected signature for
// everything that calls, and the aliased type declaration for references and
// heritage. Missing or unresolved declarations leave no default against which
// the rule can compare.
func noUnnecessaryTypeArgumentsResolveParameters(ctx *Context, node *shimast.Node) []*shimast.Node {
  var target *shimast.Node
  switch node.Kind {
  case shimast.KindTypeReference:
    target = node.AsTypeReferenceNode().TypeName
  case shimast.KindExpressionWithTypeArguments:
    // A value instantiation such as make<string> specializes a generic value.
    // Removing its arguments changes that value's callable/constructable type.
    // Heritage is the expression-shaped position whose omitted arguments may
    // instead be supplied by the declaration's defaults.
    if node.Parent.Kind != shimast.KindHeritageClause {
      return nil
    }
    target = node.Expression()
  default:
    return typeParameterDeclarations(typeParametersOfCall(ctx, node))
  }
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

// typeParametersOfCall returns the type parameters that a call fills, with type
// arguments or by inference. The call selects an instance of the signature that
// has them.
//
// The declaration of a signature does not tell them. A constructor takes those of
// its class, and a class without a constructor has the signature of its base with
// type parameters of its own.
func typeParametersOfCall(ctx *Context, call *shimast.Node) []*shimchecker.Type {
  selected := ctx.Checker.GetResolvedSignature(call)
  if selected == nil || selected.Target() == nil {
    return nil
  }
  if call.Kind == shimast.KindCallExpression || call.Kind == shimast.KindNewExpression {
    // The signature of `make<string>` or of `class Names extends Set<string> {}`
    // is an instance before the call, which then fills nothing.
    callee := ctx.Checker.GetApparentType(ctx.Checker.GetNonNullableType(ctx.Checker.GetTypeAtLocation(call.Expression())))
    if callee != nil && (slices.Contains(ctx.Checker.GetSignaturesOfType(callee, shimchecker.SignatureKindCall), selected) ||
      slices.Contains(ctx.Checker.GetSignaturesOfType(callee, shimchecker.SignatureKindConstruct), selected)) {
      return nil
    }
  }
  return selected.Target().TypeParameters()
}

// typeParameterDeclarations returns the declaration of each type parameter, or
// nil when one has none. The checker declares some itself when it composes
// generic functions.
func typeParameterDeclarations(types []*shimchecker.Type) []*shimast.Node {
  var parameters []*shimast.Node
  for _, parameter := range types {
    if parameter.Symbol() == nil {
      return nil
    }
    declarations := shimast.SymbolDeclarationsOf(parameter.Symbol())
    index := slices.IndexFunc(declarations, func(node *shimast.Node) bool { return node.Kind == shimast.KindTypeParameter })
    if index < 0 {
      return nil
    }
    parameters = append(parameters, declarations[index])
  }
  return parameters
}

func init() {
  Register(noUnnecessaryTypeArguments{})
}
