// typescript/no-misused-spread: spread copies the elements of an iterable, or
// the own enumerable properties of an object. A value of the wrong sort copies
// something else in silence: `{ ...map }` is empty, `{ ...promise }` too, and
// `[..."text"]` cuts a rich character into pieces.
//
// The rule asks the type of what is spread. In an array literal and in the
// arguments of a call it reports a string. In an object literal and in JSX
// attributes it reports a promise, a function without properties, a map, an
// array, any other iterable, an instance of a class and a class. One such part of
// a union or an intersection is enough.
// https://typescript-eslint.io/rules/no-misused-spread
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noMisusedSpread struct{}

func (noMisusedSpread) Name() string           { return "typescript/no-misused-spread" }
func (noMisusedSpread) NeedsTypeChecker() bool { return true }
func (noMisusedSpread) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSpreadElement, shimast.KindSpreadAssignment, shimast.KindJsxSpreadAttribute}
}
func (noMisusedSpread) Check(ctx *Context, node *shimast.Node) {
  // A pattern to the left of `=` takes the rest of a value and spreads nothing.
  if isDestructuringAssignmentTarget(node) {
    return
  }
  t := ctx.Checker.GetTypeAtLocation(stripParens(node.Expression()))
  if constraint := ctx.Checker.GetBaseConstraintOfType(t); constraint != nil {
    t = constraint
  }
  if node.Kind != shimast.KindSpreadElement {
    checkObjectSpread(ctx, node, t)
  } else if node.Parent.Kind != shimast.KindNewExpression && somePartOf(t, isStringLike) {
    ctx.Report(node, "Using the spread operator on a string can mishandle special characters, as can `.split(\"\")`. "+
      "Consider using `Intl.Segmenter` for locale-aware string decomposition.")
  }
}

func checkObjectSpread(ctx *Context, node *shimast.Node, t *shimchecker.Type) {
  checker := ctx.Checker
  switch {
  case isNativePromiseInstanceLike(checker, t):
    ctx.Report(node, "Using the spread operator on Promise in an object can cause unexpected behavior. Did you forget to await the promise?")
  case somePartOf(t, func(part *shimchecker.Type) bool {
    return len(checker.GetSignaturesOfType(part, shimchecker.SignatureKindCall)) != 0 && len(checker.GetPropertiesOfType(part)) == 0
  }):
    ctx.Report(node, "Using the spread operator on a function without additional properties can cause unexpected behavior. Did you forget to call the function?")
  case holdsLibraryInstance(checker, t, "Map", "ReadonlyMap", "WeakMap"):
    ctx.Report(node, "Using the spread operator on a Map in an object will result in an empty object. Did you mean to use `Object.fromEntries(map)` instead?")
  case somePartOf(t, func(part *shimchecker.Type) bool {
    return shimchecker.Checker_isArrayType(checker, part) || shimchecker.IsTupleType(part)
  }):
    ctx.Report(node, "Using the spread operator on an array in an object will result in a list of indices.")
  case !somePartOf(t, isStringLike) && somePartOf(t, func(part *shimchecker.Type) bool {
    return checker.GetPropertyOfType(part, shimchecker.Checker_getPropertyNameForKnownSymbolName(checker, "iterator")) != nil
  }):
    // The compiler itself reports the spread of a string.
    ctx.Report(node, "Using the spread operator on an Iterable in an object can cause unexpected behavior.")
  case somePartOf(t, func(part *shimchecker.Type) bool { return isInstanceOfClass(checker, part) }):
    ctx.Report(node, "Using the spread operator on class instances will lose their class prototype.")
  case somePartOf(t, isClassItself):
    ctx.Report(node, "Using the spread operator on class declarations will spread only their static properties, and will lose their class prototype.")
  }
}

// somePartOf reports whether accepts holds for t or, in a union or an
// intersection, for one of its parts.
func somePartOf(t *shimchecker.Type, accepts func(*shimchecker.Type) bool) bool {
  if t.Flags()&(shimchecker.TypeFlagsUnion|shimchecker.TypeFlagsIntersection) == 0 {
    return accepts(t)
  }
  return slices.ContainsFunc(t.Types(), func(part *shimchecker.Type) bool { return somePartOf(part, accepts) })
}

func isStringLike(t *shimchecker.Type) bool {
  return t.Flags()&shimchecker.TypeFlagsStringLike != 0
}

// holdsLibraryInstance reports whether a part of t is one of the library types
// called names, or inherits from one.
func holdsLibraryInstance(checker *shimchecker.Checker, t *shimchecker.Type, names ...string) bool {
  return somePartOf(t, func(part *shimchecker.Type) bool {
    return typeDescends(checker, part, func(own *shimchecker.Type) bool { return typeIsLibraryInstance(checker, own, names...) })
  })
}

// isInstanceOfClass reports whether t is what a constructor of the same name
// makes: an instance of a class, or of a library type such as Date.
func isInstanceOfClass(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  symbol := t.Symbol()
  return symbol != nil && !constructs(checker, t) &&
    slices.ContainsFunc(shimast.SymbolDeclarationsOf(symbol), func(declaration *shimast.Node) bool {
      return constructs(checker, checker.GetTypeOfSymbolAtLocation(symbol, declaration))
    })
}

func constructs(checker *shimchecker.Checker, t *shimchecker.Type) bool {
  return len(checker.GetSignaturesOfType(t, shimchecker.SignatureKindConstruct)) != 0
}

// isClassItself reports whether t is a class and not its instance, also with
// type arguments, as in `Set<number>`.
func isClassItself(t *shimchecker.Type) bool {
  if t.ObjectFlags()&shimchecker.ObjectFlagsInstantiationExpressionType != 0 {
    return true
  }
  symbol := t.Symbol()
  if symbol == nil {
    return false
  }
  declaration := shimast.SymbolValueDeclarationOf(symbol)
  return declaration != nil && (declaration.Kind == shimast.KindClassDeclaration || declaration.Kind == shimast.KindClassExpression)
}

func init() {
  Register(noMisusedSpread{})
}
