// noInvalidThis rejects a `this` that nothing gives a value: at the top of a
// file, and in a function that a plain call runs without a receiver.
//
// The rule follows ESLint's no-invalid-this together with the `this` parameter
// that typescript-eslint adds. Every file counts as a module, the default of
// ESLint, so a function never falls back to the global object.
// https://eslint.org/docs/latest/rules/no-invalid-this
package linthost

import (
  "encoding/json"
  "regexp"
  "slices"
  "strings"
  "unicode"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

type noInvalidThis struct{ optionsRule }

type noInvalidThisOptions struct {
  // CapIsConstructor takes a function with a capital name for one that `new`
  // calls.
  CapIsConstructor bool `json:"capIsConstructor"`
}

var noInvalidThisOptionsCache = newJSONOptionsCache(func() noInvalidThisOptions {
  return noInvalidThisOptions{CapIsConstructor: true}
})

func (noInvalidThis) Name() string           { return "no-invalid-this" }
func (noInvalidThis) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindThisKeyword} }
func (noInvalidThis) ValidateOptions(raw json.RawMessage) error {
  return noInvalidThisOptionsCache.validate(raw)
}
func (noInvalidThis) Check(ctx *Context, node *shimast.Node) {
  options, _ := noInvalidThisOptionsCache.getForContext(ctx)
  if owner := thisOwner(node); owner == nil || !hasReceiver(ctx, owner, options.CapIsConstructor) {
    ctx.Report(node, "Unexpected 'this'.")
  }
}

// thisOwner returns the function, class member or static block that decides what
// `this` means at node, or nil at the top of the file. An arrow function takes
// the `this` around it.
func thisOwner(node *shimast.Node) *shimast.Node {
  for child, cur := node, node.Parent; cur != nil; child, cur = cur, cur.Parent {
    if child.Kind == shimast.KindComputedPropertyName || child.Kind == shimast.KindDecorator {
      // These run before their member exists, with the `this` around it.
      if cur.Kind == shimast.KindParameter && cur.Parent != nil {
        cur = cur.Parent
      }
      continue
    }
    switch cur.Kind {
    case shimast.KindFunctionDeclaration,
      shimast.KindFunctionExpression,
      shimast.KindMethodDeclaration,
      shimast.KindGetAccessor,
      shimast.KindSetAccessor,
      shimast.KindConstructor,
      shimast.KindClassStaticBlockDeclaration,
      // A field initializer runs with `this` bound to the instance, or to
      // the class for a static field.
      shimast.KindPropertyDeclaration:
      return cur
    }
  }
  return nil
}

// hasReceiver reports whether owner, a result of thisOwner, runs with a value for
// `this`. A member always does. A function does when it states one, or when its
// name or its place shows how it is called.
func hasReceiver(ctx *Context, owner *shimast.Node, capIsConstructor bool) bool {
  if owner.Kind != shimast.KindFunctionDeclaration && owner.Kind != shimast.KindFunctionExpression {
    return true
  }
  return slices.ContainsFunc(owner.Parameters(), func(parameter *shimast.Node) bool {
    return identifierText(parameter.Name()) == "this"
  }) ||
    capIsConstructor && isConstructorName(identifierText(owner.Name())) ||
    placeGivesReceiver(ctx, owner, capIsConstructor) ||
    hasThisTag(ctx, owner)
}

// isConstructorName reports whether a name starts with a capital, the convention
// for a function that `new` calls.
func isConstructorName(name string) bool {
  first, _ := utf8.DecodeRuneInString(name)
  return unicode.ToLower(first) != first
}

// placeGivesReceiver reports whether the value of a function goes to a place that
// calls it with a receiver. An expression that only chooses or returns the
// function is looked through.
func placeGivesReceiver(ctx *Context, function *shimast.Node, capIsConstructor bool) bool {
  namesConstructor := func(target *shimast.Node) bool {
    return capIsConstructor && function.Name() == nil && isConstructorName(identifierText(target))
  }
  for place := function; ; {
    value, parent := outsideWrappers(place)
    switch parent.Kind {
    case shimast.KindConditionalExpression, shimast.KindExpressionWithTypeArguments:
      place = parent
    case shimast.KindBinaryExpression:
      expression := parent.AsBinaryExpression()
      switch operator := expression.OperatorToken.Kind; operator {
      case shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
        place = parent
        continue
      default:
        if !isAssignmentOperator(operator) {
          return false
        }
      }
      target := unwrapReferenceExpression(expression.Left)
      _, member := referenceMemberParts(target)
      return member || namesConstructor(target)
    case shimast.KindReturnStatement, shimast.KindArrowFunction:
      // A function called where it stands hands its result to the place of the call.
      maker := parent
      if parent.Kind == shimast.KindReturnStatement {
        maker = nearestFunction(parent)
      }
      if maker == nil || !isCalleeOfCall(maker) {
        return false
      }
      _, place = outsideWrappers(maker)
    case shimast.KindPropertyAssignment, shimast.KindPropertyDeclaration:
      return true
    case shimast.KindVariableDeclaration, shimast.KindParameter, shimast.KindBindingElement,
      shimast.KindShorthandPropertyAssignment:
      return namesConstructor(parent.Name())
    case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
      member, _ := referenceMemberParts(parent)
      if member.object != value || member.staticKey == nil || member.private ||
        !slices.Contains([]string{"apply", "bind", "call"}, *member.staticKey) || !isCalleeOfCall(parent) {
        return false
      }
      _, call := outsideWrappers(parent)
      return isReceiver(call.Arguments(), 0)
    case shimast.KindCallExpression:
      return callGivesReceiver(ctx, parent, value)
    default:
      return false
    }
  }
}

// methodsWithReceiver are the array methods that take a callback and then its
// receiver.
var methodsWithReceiver = []string{
  "every", "filter", "find", "findIndex", "findLast", "findLastIndex", "flatMap", "forEach", "map", "some",
}

// callGivesReceiver reports whether a call of a built-in function runs callback,
// one of its arguments, with a receiver.
func callGivesReceiver(ctx *Context, call, callback *shimast.Node) bool {
  arguments := call.Arguments()
  callee := unwrapReferenceExpression(call.Expression())
  member, ok := referenceMemberParts(callee)
  if !ok || member.staticKey == nil || member.private {
    return false
  }
  object, method := identifierText(stripParens(member.object)), *member.staticKey
  // The receiver follows the callback and ends the list.
  position := 0
  switch {
  case object == "Reflect" && method == "apply":
    return len(arguments) == 3 && arguments[0] == callback && isReceiver(arguments, 1)
  case strings.HasSuffix(object, "Array") && method == "from", object == "Array" && method == "fromAsync":
    position = 1
  case slices.Contains(methodsWithReceiver, method):
  case method == "parse" || method == "stringify":
    return len(arguments) > 1 && arguments[1] == callback && readsGlobalMember(ctx, callee, "JSON", method)
  default:
    return false
  }
  return len(arguments) == position+2 && arguments[position] == callback && isReceiver(arguments, position+1)
}

// isReceiver reports whether the argument at index exists and is more than a
// spelled out `null` or `undefined`.
func isReceiver(arguments []*shimast.Node, index int) bool {
  return index < len(arguments) && !isNullOrUndefined(unwrapReferenceExpression(arguments[index]))
}

// thisTagPattern finds the JSDoc tag that states what `this` is.
var thisTagPattern = regexp.MustCompile(`(?m)^[\s*]*@this`)

// hasThisTag reports whether a comment before the function states its `this`. For
// a function that is no argument of a call, the JSDoc comment of the statement
// around it counts too.
func hasThisTag(ctx *Context, function *shimast.Node) bool {
  text := ctx.File.Text()
  states := func(comment string) bool { return thisTagPattern.MatchString(commentInnerText(comment)) }
  if slices.ContainsFunc(commentsWithin(text, function.Pos(), shimscanner.SkipTrivia(text, function.Pos())), states) {
    return true
  }
  _, around := outsideWrappers(function)
  if function.Kind == shimast.KindFunctionDeclaration ||
    around.Kind == shimast.KindCallExpression || around.Kind == shimast.KindNewExpression {
    return false
  }
  for ; around.Kind != shimast.KindSourceFile && !isFunctionLikeKind(around); around = around.Parent {
    start := shimscanner.SkipTrivia(text, around.Pos())
    if pos, end, found := lastCommentInTrivia(text, around.Pos(), start); found {
      // A blank line parts a comment from what follows.
      return strings.HasPrefix(text[pos:end], "/**") && strings.Count(text[end:start], "\n") <= 1 && states(text[pos:end])
    }
  }
  return false
}

func init() {
  Register(noInvalidThis{})
}
