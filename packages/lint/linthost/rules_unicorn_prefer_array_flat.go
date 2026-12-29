// unicorn/prefer-array-flat: an array flattened by one level through another
// method. `[].concat(a, b, c)` works because `Array#concat` spreads array
// arguments, but it loses readability the moment a non-array sneaks into the
// argument list (it then gets pushed in as a single element instead of being
// flattened). `Array#flat()` has stable, type-aware semantics and is the
// supported one-line equivalent.
//
// AST-only: visit each `CallExpression` and fire on these spellings.
//
//   - `[].concat(a, b)` with at least one argument. The empty-array receiver is
//     what isolates the idiom from ordinary `.concat()` usage on real arrays.
//   - `[].concat.apply([], a)`, `[].concat.call([], ...a)`, and the same through
//     `Array.prototype`.
//   - `a.reduce((b, c) => b.concat(c), [])` and
//     `a.reduce((b, c) => [...b, ...c], [])`.
//   - `a.flatMap(b => b)`, unless the receiver starts with a capital letter, as
//     the module `Effect` does, or is a `const` set to something else than an
//     array.
//   - `_.flatten(a)`, `lodash.flatten(a)` and `underscore.flatten(a)`.
//
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/prefer-array-flat.md
package linthost

import (
  "unicode"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

type unicornPreferArrayFlat struct{}

func (unicornPreferArrayFlat) Name() string { return "unicorn/prefer-array-flat" }
func (unicornPreferArrayFlat) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (unicornPreferArrayFlat) Check(ctx *Context, node *shimast.Node) {
  callee := node.Expression()
  if callee.Kind != shimast.KindPropertyAccessExpression || hasQuestionDot(node) {
    return
  }
  receiver := stripParens(callee.Expression())
  arguments := node.Arguments()
  spelling := ""
  switch method := identifierText(callee.Name()); method {
  case "concat":
    if unicornIsEmptyArray(receiver) && len(arguments) != 0 {
      spelling = "[].concat(...arrays)"
    }
  case "apply", "call":
    if len(arguments) == 2 && unicornIsEmptyArray(stripParens(arguments[0])) &&
      (arguments[1].Kind == shimast.KindSpreadElement) == (method == "call") &&
      unicornIsArrayConcat(ctx, receiver) {
      spelling = "Array.prototype.concat." + method + "([], …)"
    }
  case "reduce":
    if len(arguments) == 2 && unicornIsEmptyArray(stripParens(arguments[1])) && unicornJoinsArrays(stripParens(arguments[0])) {
      spelling = "Array#reduce()"
    }
  case "flatMap":
    if len(arguments) == 1 && unicornReturnsItsParameter(stripParens(arguments[0])) && !unicornIsNoArray(ctx, receiver) {
      spelling = "Array#flatMap(x => x)"
    }
  case "flatten":
    if len(arguments) == 1 && arguments[0].Kind != shimast.KindSpreadElement {
      switch library := identifierText(receiver); library {
      case "_", "lodash", "underscore":
        spelling = library + ".flatten()"
      }
    }
  }
  if spelling != "" {
    ctx.Report(node, "Prefer `Array#flat()` over `"+spelling+"`.")
  }
}

// unicornIsEmptyArray reports whether expression is `[]`.
func unicornIsEmptyArray(expression *shimast.Node) bool {
  return expression.Kind == shimast.KindArrayLiteralExpression &&
    len(expression.AsArrayLiteralExpression().Elements.Nodes) == 0
}

// unicornIsArrayConcat reports whether expression reads `concat` of an empty
// array or of the prototype of `Array`.
func unicornIsArrayConcat(ctx *Context, expression *shimast.Node) bool {
  if expression.Kind != shimast.KindPropertyAccessExpression || identifierText(expression.Name()) != "concat" {
    return false
  }
  owner := stripParens(expression.Expression())
  return unicornIsEmptyArray(owner) || readsGlobalMember(ctx, owner, "Array", "prototype")
}

// unicornArrowBody returns the names of the parameters of an arrow function and
// the expression it returns, or nil for one written in another way.
func unicornArrowBody(fn *shimast.Node) (names []string, body *shimast.Node) {
  if fn.Kind != shimast.KindArrowFunction || hasModifier(fn, shimast.KindAsyncKeyword) || fn.Body().Kind == shimast.KindBlock {
    return nil, nil
  }
  for _, parameter := range fn.Parameters() {
    declaration := parameter.AsParameterDeclaration()
    name := identifierText(declaration.Name())
    if name == "" || declaration.DotDotDotToken != nil || declaration.Initializer != nil {
      return nil, nil
    }
    names = append(names, name)
  }
  return names, stripParens(fn.Body())
}

func unicornReturnsItsParameter(fn *shimast.Node) bool {
  names, body := unicornArrowBody(fn)
  return len(names) == 1 && identifierText(body) == names[0]
}

// unicornJoinsArrays reports whether the reducer only appends the elements of
// its second parameter to its first.
func unicornJoinsArrays(fn *shimast.Node) bool {
  names, body := unicornArrowBody(fn)
  if len(names) != 2 {
    return false
  }
  switch body.Kind {
  case shimast.KindCallExpression:
    callee, arguments := body.Expression(), body.Arguments()
    return callee.Kind == shimast.KindPropertyAccessExpression && identifierText(callee.Name()) == "concat" &&
      !hasQuestionDot(body) && !hasQuestionDot(callee) && len(arguments) == 1 &&
      identifierText(stripParens(callee.Expression())) == names[0] && identifierText(stripParens(arguments[0])) == names[1]
  case shimast.KindArrayLiteralExpression:
    elements := body.AsArrayLiteralExpression().Elements.Nodes
    if len(elements) != 2 {
      return false
    }
    for i, element := range elements {
      if element.Kind != shimast.KindSpreadElement || identifierText(stripParens(element.Expression())) != names[i] {
        return false
      }
    }
    return true
  }
  return false
}

// unicornIsNoArray reports whether the receiver of `flatMap` is something else
// than an array: a name in the style of a class or module, or a `const` whose
// value the source shows.
func unicornIsNoArray(ctx *Context, receiver *shimast.Node) bool {
  name := identifierText(receiver)
  if name == "" {
    return false
  }
  first, _ := utf8.DecodeRuneInString(name)
  value := stripParens(constantInitializer(ctx, receiver))
  if value == nil {
    return unicode.IsUpper(first)
  }
  switch value.Kind {
  case shimast.KindArrayLiteralExpression:
    return false
  case shimast.KindNewExpression:
    return identifierText(value.Expression()) != "Array"
  case shimast.KindObjectLiteralExpression, shimast.KindArrowFunction, shimast.KindFunctionExpression,
    shimast.KindClassExpression, shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTemplateExpression, shimast.KindNumericLiteral, shimast.KindBigIntLiteral,
    shimast.KindRegularExpressionLiteral, shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNullKeyword:
    return true
  }
  return unicode.IsUpper(first)
}

func init() {
  Register(unicornPreferArrayFlat{})
}
