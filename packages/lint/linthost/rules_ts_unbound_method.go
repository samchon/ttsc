// unboundMethod reports a property access that names a class instance
// method but is used as a value instead of being immediately invoked.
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
)

const unboundMethodMessage = "Avoid referencing an unbound method which may cause unintentional scoping of `this`."

type unboundMethod struct{}

func (unboundMethod) Name() string { return "typescript/unbound-method" }
func (unboundMethod) NeedsTypeChecker() bool {
  return true
}
func (unboundMethod) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyAccessExpression, shimast.KindBindingElement}
}
func (unboundMethod) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  if node.Kind == shimast.KindBindingElement {
    checkUnboundMethodBinding(ctx, node)
    return
  }
  access := node.AsPropertyAccessExpression()
  if access == nil || access.Name() == nil {
    return
  }
  if unboundMethodSafePosition(node) {
    return
  }
  symbol := ctx.Checker.GetSymbolAtLocation(access.Name())
  if symbol == nil {
    return
  }
  if !unboundMethodSymbolIsClassMethod(symbol) {
    return
  }
  ctx.Report(node, unboundMethodMessage)
}

// checkUnboundMethodBinding reports `const { method } = object`, which takes the
// method away from its receiver as `object.method` does.
func checkUnboundMethodBinding(ctx *Context, node *shimast.Node) {
  if node.Parent == nil || node.Parent.Kind != shimast.KindObjectBindingPattern {
    return
  }
  element := node.AsBindingElement()
  key := element.PropertyName
  if key == nil {
    key = element.Name()
  }
  name := staticPropertyKey(nil, key)
  if element.DotDotDotToken != nil || name == "" {
    return
  }
  source := ctx.Checker.GetTypeAtLocation(node.Parent)
  if source != nil && unboundMethodSymbolIsClassMethod(ctx.Checker.GetPropertyOfType(source, name)) {
    ctx.Report(key, unboundMethodMessage)
  }
}

// unboundMethodSafePosition reports whether the place of node uses the method
// without carrying it away: a call, a test, a comparison, an assignment target,
// or the object of another access such as `object.method.bind(object)`. It
// follows `isSafeUse` of typescript-eslint.
func unboundMethodSafePosition(node *shimast.Node) bool {
  parent := node.Parent
  if parent == nil {
    return false
  }
  switch parent.Kind {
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
  object, _, _ := propertyAccessParts(target)
  method, _, _ := propertyAccessParts(node)
  return object != nil && object.Kind == shimast.KindThisKeyword &&
    method != nil && method.Kind == shimast.KindSuperKeyword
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
    if decl == nil {
      continue
    }
    if decl.Kind != shimast.KindMethodDeclaration {
      continue
    }
    if hasModifier(decl, shimast.KindStaticKeyword) || takesNoReceiver(decl) {
      continue
    }
    return true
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
