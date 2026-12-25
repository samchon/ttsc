// unboundMethod reports a member access that names a class instance
// method but is used as a value instead of being immediately invoked, as
// `obj.method`, `obj["method"]` or `{ method }` taken out of `obj`.
// JavaScript methods are not bound to their receiver — `obj.method`,
// once extracted, loses the `this` binding the body relies on, so
// passing it as a callback (`setTimeout(obj.method, 0)`) or aliasing
// it (`const f = obj.method`) silently breaks at the first `this.x`
// dereference. typescript-eslint:
// https://typescript-eslint.io/rules/unbound-method/
//
// Type-aware. The Checker resolves the property's symbol; the rule
// fires when any of the symbol's declarations is a class
// MethodDeclaration. The conservative baseline skips:
//
//   - the callee of a call and the tag of a template (`obj.method()`);
//   - the target of an assignment (`obj.method = fn`);
//   - the object of another access (`obj.method.bind(obj)`);
//   - a test or comparison (`if (obj.method)`, `!obj.method`, `typeof`);
//   - methods that declare `this: void`;
//   - static methods (the constructor that owns them is stably bound);
//   - methods declared only as MethodSignature on an interface or
//     type literal (those are structural — the runtime value may be a
//     plain function property, and flagging them at every consumer
//     produces too many false positives).
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

const unboundMethodMessage = "Avoid referencing an unbound method which may cause unintentional scoping of `this`."

type unboundMethod struct{}

func (unboundMethod) Name() string { return "typescript/unbound-method" }
func (unboundMethod) NeedsTypeChecker() bool {
  return true
}
func (unboundMethod) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindPropertyAccessExpression,
    shimast.KindElementAccessExpression,
    shimast.KindBindingElement,
    shimast.KindBinaryExpression,
  }
}
func (unboundMethod) Check(ctx *Context, node *shimast.Node) {
  switch node.Kind {
  case shimast.KindBindingElement:
    checkUnboundMethodBinding(ctx, node)
  case shimast.KindBinaryExpression:
    checkUnboundMethodAssignment(ctx, node.AsBinaryExpression())
  case shimast.KindPropertyAccessExpression:
    if !unboundMethodSafePosition(node) && unboundMethodSymbolIsClassMethod(ctx.Checker.GetSymbolAtLocation(node.Name())) {
      ctx.Report(node, unboundMethodMessage)
    }
  case shimast.KindElementAccessExpression:
    // Most keys in brackets are indexes the syntax does not tell.
    parts, ok := referenceMemberParts(node)
    if !ok || parts.staticKey == nil || unboundMethodSafePosition(node) {
      return
    }
    object := ctx.Checker.GetNonNullableType(ctx.Checker.GetTypeAtLocation(parts.object))
    if unboundMethodSymbolIsClassMethod(ctx.Checker.GetPropertyOfType(object, *parts.staticKey)) {
      ctx.Report(node, unboundMethodMessage)
    }
  }
}

// checkUnboundMethodAssignment reports the keys by which `({ method } = object)`
// takes methods away, as checkUnboundMethodBinding does for a declaration.
func checkUnboundMethodAssignment(ctx *Context, assignment *shimast.BinaryExpression) {
  pattern := assignment.Left
  if assignment.OperatorToken.Kind != shimast.KindEqualsToken || pattern.Kind != shimast.KindObjectLiteralExpression {
    return
  }
  var source *shimchecker.Type
  for _, property := range pattern.AsObjectLiteralExpression().Properties.Nodes {
    switch property.Kind {
    case shimast.KindPropertyAssignment, shimast.KindShorthandPropertyAssignment:
    default:
      continue
    }
    name, known := staticPropertyName(property.Name())
    if !known {
      continue
    }
    if source == nil {
      source = ctx.Checker.GetTypeAtLocation(assignment.Right)
    }
    if unboundMethodSymbolIsClassMethod(ctx.Checker.GetPropertyOfType(source, name)) {
      ctx.Report(property.Name(), unboundMethodMessage)
    }
  }
}

// checkUnboundMethodBinding reports `const { method } = object`, which takes the
// method away from its receiver as `object.method` does.
func checkUnboundMethodBinding(ctx *Context, node *shimast.Node) {
  if node.Parent.Kind != shimast.KindObjectBindingPattern {
    return
  }
  element := node.AsBindingElement()
  key := element.PropertyName
  if key == nil {
    key = element.Name()
  }
  name, known := staticPropertyName(key)
  if element.DotDotDotToken != nil || !known {
    return
  }
  source := ctx.Checker.GetTypeAtLocation(node.Parent)
  if unboundMethodSymbolIsClassMethod(ctx.Checker.GetPropertyOfType(source, name)) {
    ctx.Report(key, unboundMethodMessage)
  }
}

// unboundMethodSafePosition reports whether the place of node uses the method
// without carrying it away: a call, a test, a comparison, an assignment target,
// or the object of another access such as `object.method.bind(object)`. It
// follows `isSafeUse` of typescript-eslint.
func unboundMethodSafePosition(node *shimast.Node) bool {
  switch parent := node.Parent; parent.Kind {
  case shimast.KindIfStatement, shimast.KindForStatement, shimast.KindWhileStatement, shimast.KindDoStatement,
    shimast.KindSwitchStatement, shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression,
    shimast.KindPostfixUnaryExpression, shimast.KindTypeOfExpression, shimast.KindDeleteExpression,
    shimast.KindVoidExpression, shimast.KindTaggedTemplateExpression:
    return true
  case shimast.KindPrefixUnaryExpression:
    switch parent.AsPrefixUnaryExpression().Operator {
    case shimast.KindExclamationToken, shimast.KindPlusPlusToken, shimast.KindMinusMinusToken:
      return true
    }
  case shimast.KindCallExpression:
    return parent.AsCallExpression().Expression == node
  case shimast.KindConditionalExpression:
    return parent.AsConditionalExpression().Condition == node
  case shimast.KindParenthesizedExpression, shimast.KindAsExpression, shimast.KindSatisfiesExpression,
    shimast.KindTypeAssertionExpression, shimast.KindNonNullExpression:
    return unboundMethodSafePosition(parent)
  case shimast.KindBinaryExpression:
    binary := parent.AsBinaryExpression()
    switch binary.OperatorToken.Kind {
    case shimast.KindEqualsEqualsToken, shimast.KindEqualsEqualsEqualsToken,
      shimast.KindExclamationEqualsToken, shimast.KindExclamationEqualsEqualsToken,
      shimast.KindInstanceOfKeyword, shimast.KindInKeyword:
      return true
    case shimast.KindEqualsToken:
      return binary.Left == node || unboundMethodRestatesSuper(binary.Left, node)
    case shimast.KindAmpersandAmpersandToken, shimast.KindQuestionQuestionToken:
      return binary.Left == node || unboundMethodSafePosition(parent)
    case shimast.KindBarBarToken:
      return unboundMethodSafePosition(parent)
    }
  }
  return false
}

// unboundMethodRestatesSuper reports `this.method = super.method`, which keeps
// the receiver.
func unboundMethodRestatesSuper(target, node *shimast.Node) bool {
  written, ok := referenceMemberParts(target)
  if !ok || written.object.Kind != shimast.KindThisKeyword {
    return false
  }
  read, ok := referenceMemberParts(node)
  return ok && read.object.Kind == shimast.KindSuperKeyword
}

// unboundMethodSymbolIsClassMethod reports whether symbol denotes a
// non-static class instance method. The rule ignores plain method
// signatures on interfaces and type literals because those are
// structural — the runtime value may be a regular function rather
// than a bound class member, and flagging them at every consumer
// would produce a high false-positive volume. Static methods slip
// past this check because they are accessed through the class
// constructor itself, which is bound for the lifetime of the
// program.
func unboundMethodSymbolIsClassMethod(symbol *shimast.Symbol) bool {
  if symbol == nil {
    return false
  }
  for _, decl := range shimast.SymbolDeclarationsOf(symbol) {
    if decl.Kind == shimast.KindMethodDeclaration && !hasModifier(decl, shimast.KindStaticKeyword) && !takesNoReceiver(decl) {
      return true
    }
  }
  return false
}

// takesNoReceiver reports whether a method declares `this: void`, which states
// that it may be called without one.
func takesNoReceiver(method *shimast.Node) bool {
  parameters := method.Parameters()
  if len(parameters) == 0 || identifierText(parameters[0].Name()) != "this" {
    return false
  }
  receiver := parameters[0].Type()
  return receiver != nil && receiver.Kind == shimast.KindVoidKeyword
}

func init() {
  Register(unboundMethod{})
}
