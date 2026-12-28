// typescript/no-misused-spread: spread copies the elements of an iterable, or
// the own enumerable properties of an object. A value of the wrong sort copies
// something else in silence: `{ ...map }` is empty, `{ ...promise }` too, and
// `[..."text"]` cuts a rich character into pieces.
//
// The rule asks the type of what is spread. In an array literal and in the
// arguments of a call it reports a string. In an object literal and in JSX
// attributes it reports a promise, a function without properties, a map, an
// array, any other iterable, an instance of a class and a class. One such part of
// a union or an intersection is enough. The option `allow` names types that may
// be spread.
//
// A promise gets the suggestion to await it, and a map the one to spread
// `Object.fromEntries(map)`.
// https://typescript-eslint.io/rules/no-misused-spread
package linthost

import (
  "encoding/json"
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

type noMisusedSpread struct{ optionsRule }

type noMisusedSpreadOptions struct {
  allow []typeOrValueSpecifier
}

var noMisusedSpreadOptionsCache = newRuleOptionsCache(func(raw json.RawMessage) (noMisusedSpreadOptions, error) {
  options := noMisusedSpreadOptions{}
  err := readRuleObject(raw, map[string]func(json.RawMessage) error{
    "allow": specifierListOption(&options.allow),
  })
  return options, err
})

func (noMisusedSpread) Name() string { return "typescript/no-misused-spread" }
func (noMisusedSpread) ValidateOptions(raw json.RawMessage) error {
  _, err := noMisusedSpreadOptionsCache.get(raw)
  return err
}
func (noMisusedSpread) NeedsTypeChecker() bool { return true }
func (noMisusedSpread) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSpreadElement, shimast.KindSpreadAssignment, shimast.KindJsxSpreadAttribute}
}
func (noMisusedSpread) Check(ctx *Context, node *shimast.Node) {
  options, err := noMisusedSpreadOptionsCache.getForContext(ctx)
  // A pattern to the left of `=` takes the rest of a value and spreads nothing.
  if err != nil || isDestructuringAssignmentTarget(node) {
    return
  }
  value := stripParens(node.Expression())
  t := ctx.Checker.GetTypeAtLocation(value)
  if constraint := ctx.Checker.GetBaseConstraintOfType(t); constraint != nil {
    t = constraint
  }
  if typeMatchesSomeSpecifier(ctx, t, options.allow) {
    return
  }
  if node.Kind != shimast.KindSpreadElement {
    checkObjectSpread(ctx, node, value, t)
  } else if node.Parent.Kind != shimast.KindNewExpression && somePartOf(t, isStringLike) {
    ctx.Report(node, "Using the spread operator on a string can mishandle special characters, as can `.split(\"\")`. "+
      "Consider using `Intl.Segmenter` for locale-aware string decomposition, or allow the type with the option `allow`.")
  }
}

func checkObjectSpread(ctx *Context, node, value *shimast.Node, t *shimchecker.Type) {
  checker := ctx.Checker
  switch {
  case isNativePromiseInstanceLike(checker, t):
    reportSpreadWith(ctx, node, "Using the spread operator on Promise in an object can cause unexpected behavior. Did you forget to await the promise?",
      "Add `await` operator.", awaitedSpread(ctx, value))
  case somePartOf(t, func(part *shimchecker.Type) bool {
    return len(checker.GetSignaturesOfType(part, shimchecker.SignatureKindCall)) != 0 && len(checker.GetPropertiesOfType(part)) == 0
  }):
    ctx.Report(node, "Using the spread operator on a function without additional properties can cause unexpected behavior. Did you forget to call the function?")
  case holdsLibraryInstance(checker, t, "Map", "ReadonlyMap", "WeakMap"):
    const message = "Using the spread operator on a Map in an object will result in an empty object. Did you mean to use `Object.fromEntries(map)` instead?"
    // The entries of a WeakMap cannot be read, and `fromEntries` takes a map only.
    if slices.ContainsFunc(promiseUnionParts(t), func(part *shimchecker.Type) bool {
      return !holdsLibraryInstance(checker, part, "Map", "ReadonlyMap")
    }) {
      ctx.Report(node, message)
      return
    }
    reportSpreadWith(ctx, node, message, "Replace map spread in object with `Object.fromEntries()`.", mapSpreadEntries(ctx, node, value))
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

func reportSpreadWith(ctx *Context, node *shimast.Node, message, title string, edit TextEdit) {
  if touchesSyntaxError(ctx.File, node.Parent) {
    ctx.Report(node, message)
    return
  }
  ctx.ReportSuggestion(node, message, title, edit)
}

// awaitedSpread returns the edit that puts `await` before value.
func awaitedSpread(ctx *Context, value *shimast.Node) TextEdit {
  start, end := tokenRange(ctx.File, value)
  text := nodeText(ctx.File, value)
  if shimast.GetExpressionPrecedence(value) < shimast.OperatorPrecedenceUnary {
    text = "(" + text + ")"
  }
  return TextEdit{Pos: start, End: end, Text: "await " + text}
}

// mapSpreadEntries returns the edit that makes an object of the entries of
// value. It takes the place of an object literal that holds nothing else.
func mapSpreadEntries(ctx *Context, node, value *shimast.Node) TextEdit {
  text := nodeText(ctx.File, value)
  if shimast.GetExpressionPrecedence(value) == shimast.OperatorPrecedenceComma {
    text = "(" + text + ")"
  }
  start, end := tokenRange(ctx.File, value)
  if object := node.Parent; object.Kind == shimast.KindObjectLiteralExpression && len(object.Properties()) == 1 {
    from, to := tokenRange(ctx.File, object)
    if source := ctx.File.Text(); !hasCommentBetween(source, from, start) && !hasCommentBetween(source, end, to) {
      start, end = from, to
    }
  }
  return TextEdit{Pos: start, End: end, Text: "Object.fromEntries(" + text + ")"}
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
