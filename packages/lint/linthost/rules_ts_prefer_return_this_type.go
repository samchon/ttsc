// typescript/prefer-return-this-type: when an instance method always
// `return this`, declare its return type as `this` instead of the
// enclosing class name. The `this` polymorphic-receiver type keeps the
// narrower subclass type at the call site so chained calls stay
// polymorphic: `subclass.fluent().subclassOnly()` only type-checks if
// `fluent()` is declared `: this` rather than `: Base`.
// typescript-eslint:
// https://typescript-eslint.io/rules/prefer-return-this-type/
//
// Requires a bound Program through the Checker-aware Engine. The compiler's
// reachability flags distinguish implicit undefined returns from complete
// branches; an unbound parser-only AST cannot establish that distinction.
// Explicit annotation syntax and returned expressions are inspected directly.
//
// Skipped:
//   - methods whose return type is already `this`;
//   - methods without an explicit declared return type (the upstream
//     rule only proposes a narrower annotation when one is already
//     present — adding a brand-new annotation is the job of
//     `explicit-function-return-type`);
//   - constructors, accessors, generators, and `async` methods (each
//     has return-shape semantics the `this` rewrite does not preserve);
//   - methods with no body (overload signatures, abstract members);
//   - annotations that do not name the class, such as `unknown` or a base type;
//   - methods with reachable fallthrough, a bare return, or a returned
//     expression other than the `this` keyword. A union such as `A | undefined`
//     admits them, as long as no returned value may be another instance.
package linthost

import (
  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
)

// preferReturnThisType narrows explicit fluent annotations of methods and of
// arrow functions in properties. The annotation has to name the class, alone or
// in a union. Alone, no normal completion may fall through or return a value
// other than this. The bound compiler owns reachability; nested functions
// retain their own return scope.
type preferReturnThisType struct{}

func (preferReturnThisType) Name() string { return "typescript/prefer-return-this-type" }
func (preferReturnThisType) NeedsTypeChecker() bool {
  return true
}
func (preferReturnThisType) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindMethodDeclaration, shimast.KindPropertyDeclaration}
}
func (preferReturnThisType) Check(ctx *Context, node *shimast.Node) {
  if ctx.Checker == nil {
    return
  }
  // Skip static members — the upstream rule targets instance-method
  // chains where the receiver type is the subclass; static dispatch
  // uses the class itself and `this` rewriting changes nothing.
  class := node.Parent
  if class == nil || class.Kind != shimast.KindClassDeclaration && class.Kind != shimast.KindClassExpression ||
    hasModifier(node, shimast.KindStaticKeyword) {
    return
  }
  function := node
  if node.Kind == shimast.KindPropertyDeclaration {
    // Only an arrow function keeps the `this` of the instance.
    function = stripParens(node.AsPropertyDeclaration().Initializer)
    if function == nil || function.Kind != shimast.KindArrowFunction {
      return
    }
  } else if node.AsMethodDeclaration().AsteriskToken != nil {
    return
  }
  // The return shape of an async or generator function is wrapped
  // (`Promise<...>` / `Generator<...>`) and not directly `this`.
  body := function.Body()
  if body == nil || hasAsyncModifier(function) {
    return
  }
  // The rewrite-target is the existing annotation; without one, adding
  // `this` would force a new annotation that the upstream rule does not
  // propose.
  annotation := function.Type()
  if annotation == nil || isJSDocGraft(annotation) {
    return
  }
  named, union := preferReturnThisTypeNamedClass(class, annotation)
  if named == nil {
    return
  }
  // The bound compiler's reachability flag owns fallthrough, including
  // conditional and try/finally paths. Finding a return is not proof that
  // every normal completion returns a value. The compiler also flags an arrow
  // function whose body is an expression, although that body is its result.
  if !union && body.Kind == shimast.KindBlock && function.Flags&shimast.NodeFlagsHasImplicitReturn != 0 {
    return
  }
  if preferReturnThisTypeReturnsThis(ctx, body, named, union) {
    ctx.Report(named, preferReturnThisTypeMessage)
  }
}

const preferReturnThisTypeMessage = "The only instance returned is `this` — declare the return type as `this` so subclass call sites keep the narrower receiver type."

// preferReturnThisTypeNamedClass returns the part of annotation that names
// class, and whether it stands in a union.
func preferReturnThisTypeNamedClass(class, annotation *shimast.Node) (*shimast.Node, bool) {
  name := identifierText(class.Name())
  if name == "" {
    return nil, false
  }
  names := func(node *shimast.Node) bool {
    return node.Kind == shimast.KindTypeReference &&
      identifierText(node.AsTypeReferenceNode().TypeName) == name
  }
  for annotation.Kind == shimast.KindParenthesizedType {
    annotation = annotation.Type()
  }
  if annotation.Kind == shimast.KindUnionType {
    for _, part := range unionOrIntersectionTypes(annotation) {
      if names(part) {
        return part, true
      }
    }
    return nil, false
  }
  if names(annotation) {
    return annotation, false
  }
  return nil, false
}

// preferReturnThisTypeReturnsThis reports whether body returns the `this`
// keyword and no other instance. Beside a union, a returned value that cannot
// be an instance is accepted, and so is none.
func preferReturnThisTypeReturnsThis(ctx *Context, body, named *shimast.Node, union bool) bool {
  returnsThis, returnsOther := false, false
  var judge func(*shimast.Node)
  judge = func(value *shimast.Node) {
    value = stripParens(value)
    switch {
    case value != nil && value.Kind == shimast.KindThisKeyword:
      returnsThis = true
    case value != nil && value.Kind == shimast.KindConditionalExpression:
      conditional := value.AsConditionalExpression()
      judge(conditional.WhenTrue)
      judge(conditional.WhenFalse)
    case !union || value != nil && preferReturnThisTypeMayBeInstance(ctx, value, named):
      returnsOther = true
    }
  }
  if body.Kind != shimast.KindBlock {
    judge(body)
  } else {
    preferReturnThisTypeEachReturn(body, judge)
  }
  return returnsThis && !returnsOther
}

// preferReturnThisTypeMayBeInstance reports whether value may be an instance of
// the class that named refers to.
func preferReturnThisTypeMayBeInstance(ctx *Context, value, named *shimast.Node) bool {
  instance := ctx.Checker.GetTypeAtLocation(named)
  valueType := ctx.Checker.GetTypeAtLocation(value)
  if instance == nil || valueType == nil {
    return true
  }
  parts := []*shimchecker.Type{valueType}
  if valueType.Flags()&shimchecker.TypeFlagsUnion != 0 {
    parts = valueType.Types()
  }
  for _, part := range parts {
    if part.Flags()&(shimchecker.TypeFlagsUndefined|shimchecker.TypeFlagsNull) == 0 &&
      ctx.Checker.IsTypeAssignableTo(part, instance) {
      return true
    }
  }
  return false
}

// preferReturnThisTypeEachReturn visits the value of every return statement of
// body, nil for a bare one. Nested functions retain their own return scope.
func preferReturnThisTypeEachReturn(body *shimast.Node, visit func(*shimast.Node)) {
  var walk func(*shimast.Node)
  walk = func(n *shimast.Node) {
    if n == nil {
      return
    }
    if n != body && isFunctionLikeKind(n) {
      return
    }
    if n.Kind == shimast.KindReturnStatement {
      visit(n.AsReturnStatement().Expression)
      return
    }
    n.ForEachChild(func(child *shimast.Node) bool {
      walk(child)
      return false
    })
  }
  walk(body)
}

func init() {
  Register(preferReturnThisType{})
}
