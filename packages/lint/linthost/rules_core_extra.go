// More ESLint core rules: classes and constructors, getters, awaits in loops,
// optional chains, coercions, and the modern forms of some `Object` calls. None
// asks for a type. The ones that name a global ask the scopes of the file.
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// noAwaitInLoop reports explicit and implicit awaits evaluated in a repeated
// loop position. Initializers and iterable expressions run only once per loop,
// while tests, updates, bodies, nested for-await statements, and await-using
// declarations in repeated positions serialize iterations.
// https://eslint.org/docs/latest/rules/no-await-in-loop
type noAwaitInLoop struct{}

func (noAwaitInLoop) Name() string { return "no-await-in-loop" }
func (noAwaitInLoop) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindAwaitExpression,
    shimast.KindForOfStatement,
    shimast.KindVariableDeclarationList,
  }
}
func (noAwaitInLoop) Check(ctx *Context, node *shimast.Node) {
  if node == nil || !isAwaitInLoopCandidate(node) {
    return
  }
  child := node
  for parent := node.Parent; parent != nil && !isAwaitInLoopBoundary(parent); parent = parent.Parent {
    if isRepeatedLoopPosition(child, parent) {
      ctx.Report(node, "Unexpected `await` inside a loop — iterations run sequentially; prefer `Promise.all` when independent.")
      return
    }
    child = parent
  }
}

func isAwaitInLoopCandidate(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindAwaitExpression:
    return true
  case shimast.KindForOfStatement:
    statement := node.AsForInOrOfStatement()
    return statement != nil && statement.AwaitModifier != nil
  case shimast.KindVariableDeclarationList:
    return isAwaitUsingDeclarationList(node)
  default:
    return false
  }
}

func isAwaitInLoopBoundary(node *shimast.Node) bool {
  if isFunctionLikeKind(node) {
    return true
  }
  if node == nil || node.Kind != shimast.KindForOfStatement {
    return false
  }
  statement := node.AsForInOrOfStatement()
  return statement != nil && statement.AwaitModifier != nil
}

func isRepeatedLoopPosition(child, parent *shimast.Node) bool {
  switch parent.Kind {
  case shimast.KindForStatement:
    statement := parent.AsForStatement()
    return statement != nil &&
      (child == statement.Condition || child == statement.Incrementor || child == statement.Statement)
  case shimast.KindForInStatement, shimast.KindForOfStatement:
    statement := parent.AsForInOrOfStatement()
    return statement != nil &&
      (child == statement.Statement ||
        (child == statement.Initializer && isAwaitUsingDeclarationList(child)))
  case shimast.KindWhileStatement:
    statement := parent.AsWhileStatement()
    return statement != nil && (child == statement.Expression || child == statement.Statement)
  case shimast.KindDoStatement:
    statement := parent.AsDoStatement()
    return statement != nil && (child == statement.Expression || child == statement.Statement)
  default:
    return false
  }
}

func isAwaitUsingDeclarationList(node *shimast.Node) bool {
  return node != nil && node.Kind == shimast.KindVariableDeclarationList &&
    shimast.GetCombinedNodeFlags(node)&shimast.NodeFlagsBlockScoped == shimast.NodeFlagsAwaitUsing
}

// noDupeClassMembers reports two declarations of the same member on a
// single class. The later declaration silently overwrites the earlier
// one at runtime; ESLint enforces this because the syntax does not.
// https://eslint.org/docs/latest/rules/no-dupe-class-members
//
// Members are deduplicated by their (name, static) identity: an
// instance property and a static property of the same name coexist, as
// do a getter and a setter for the same property, but a getter and a
// regular method on the same key do not. Bodiless method declarations are
// TypeScript overload signatures and are not counted.
type noDupeClassMembers struct{}

func (noDupeClassMembers) Name() string { return "no-dupe-class-members" }
func (noDupeClassMembers) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindClassDeclaration, shimast.KindClassExpression}
}
func (noDupeClassMembers) Check(ctx *Context, node *shimast.Node) {
  members := classMembers(node)
  if len(members) == 0 {
    return
  }
  type slot struct {
    name   string
    static bool
  }
  seen := map[slot]map[string]bool{}
  for _, member := range members {
    if member == nil {
      continue
    }
    // A bodiless method is an overload signature (or an abstract or ambient
    // declaration). Overload sets legitimately repeat one name before their
    // single implementation, so only members with a body take part.
    if member.Kind == shimast.KindMethodDeclaration && member.Body() == nil {
      continue
    }
    name, kind, ok := classMemberSlot(member)
    if !ok {
      continue
    }
    key := slot{name: name, static: hasModifier(member, shimast.KindStaticKeyword)}
    kinds := seen[key]
    if kinds == nil {
      kinds = map[string]bool{}
      seen[key] = kinds
    }
    if kinds[kind] || kinds["data"] || kind == "data" && len(kinds) > 0 {
      ctx.Report(member, "Duplicate class member `"+name+"`.")
    }
    kinds[kind] = true
  }
}

// classMembers returns the member list of a class declaration or
// expression. Returns nil for any other kind so the helper is safe to
// call from a multi-visit rule.
func classMembers(node *shimast.Node) []*shimast.Node {
  switch node.Kind {
  case shimast.KindClassDeclaration:
    if decl := node.AsClassDeclaration(); decl != nil && decl.Members != nil {
      return decl.Members.Nodes
    }
  case shimast.KindClassExpression:
    if expr := node.AsClassExpression(); expr != nil && expr.Members != nil {
      return expr.Members.Nodes
    }
  }
  return nil
}

// classMemberSlot extracts the (name, kind) identity for a class
// member. Constructors and members whose computed name is not a literal are
// skipped — the rule cannot reason about them statically. The kind distinguishes
// getter/setter pairs from regular method/property declarations so a
// getter+setter on the same name does not trip the dupe check.
func classMemberSlot(member *shimast.Node) (string, string, bool) {
  if member == nil {
    return "", "", false
  }
  switch member.Kind {
  case shimast.KindMethodDeclaration,
    shimast.KindPropertyDeclaration,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor:
    name, known := staticPropertyName(member.Name())
    if !known {
      return "", "", false
    }
    var kind string
    switch member.Kind {
    case shimast.KindGetAccessor:
      kind = "get"
    case shimast.KindSetAccessor:
      kind = "set"
    default:
      kind = "data"
    }
    return name, kind, true
  }
  return "", "", false
}

// noThisBeforeSuper reports a derived constructor that references
// `this` (or `super.x`) in front of the first `super()` call in its text. ES
// throws a ReferenceError at runtime; the lint rule catches it before
// the program ever runs. It does not follow the paths through the constructor.
// https://eslint.org/docs/latest/rules/no-this-before-super
//
// Trigger: the class declaration has a `HeritageClause` of kind
// `extends`, the constructor body exists, and a `this` / `super.`
// reference appears textually before the end of the first `super()` call,
// whose arguments run before it binds `this`. The walk stops at nested
// function-like boundaries so a `this` inside an inner arrow does not count.
type noThisBeforeSuper struct{}

func (noThisBeforeSuper) Name() string { return "no-this-before-super" }
func (noThisBeforeSuper) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindConstructor}
}
func (noThisBeforeSuper) Check(ctx *Context, node *shimast.Node) {
  parent := node.Parent
  if parent == nil || !classExtendsAnother(parent) {
    return
  }
  ctor := node.AsConstructorDeclaration()
  if ctor == nil || ctor.Body == nil {
    return
  }
  var superCallEnd = -1
  walkConstructorBody(ctor.Body, func(child *shimast.Node) {
    if child == nil || superCallEnd >= 0 {
      return
    }
    if child.Kind == shimast.KindCallExpression {
      call := child.AsCallExpression()
      if call != nil && call.Expression != nil && call.Expression.Kind == shimast.KindSuperKeyword {
        superCallEnd = child.End()
      }
    }
  })
  walkConstructorBody(ctor.Body, func(child *shimast.Node) {
    if child == nil || superCallEnd >= 0 && child.Pos() >= superCallEnd {
      return
    }
    switch child.Kind {
    case shimast.KindThisKeyword:
      ctx.Report(child, "`this` referenced before `super()` call in a derived constructor.")
    case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
      if member, ok := referenceMemberParts(child); ok && member.object.Kind == shimast.KindSuperKeyword {
        ctx.Report(child, "`super.` access before `super()` call in a derived constructor.")
      }
    }
  })
}

// classExtendsAnother reports whether the class declaration/expression
// has a non-empty `extends` heritage clause. Base classes (no extends)
// are skipped — `this` is legal before any super call there.
func classExtendsAnother(class *shimast.Node) bool {
  return superclassExpression(class) != nil
}

// superclassExpression returns the expression a class extends, without its type
// arguments, or nil.
func superclassExpression(class *shimast.Node) *shimast.Node {
  var clauses *shimast.NodeList
  switch class.Kind {
  case shimast.KindClassDeclaration:
    clauses = class.AsClassDeclaration().HeritageClauses
  case shimast.KindClassExpression:
    clauses = class.AsClassExpression().HeritageClauses
  }
  if clauses == nil {
    return nil
  }
  for _, clause := range clauses.Nodes {
    heritage := clause.AsHeritageClause()
    if heritage.Token == shimast.KindExtendsKeyword && heritage.Types != nil && len(heritage.Types.Nodes) != 0 {
      return heritage.Types.Nodes[0].AsExpressionWithTypeArguments().Expression
    }
  }
  return nil
}

// walkConstructorBody walks every descendant of body, skipping into
// nested function-like scopes so a `this` inside an inner arrow does
// not get attributed to the surrounding constructor. A field value and a
// static block of a nested class have a `this` of their own, too, while the
// computed name of any member runs in the constructor.
func walkConstructorBody(body *shimast.Node, visit func(*shimast.Node)) {
  if body == nil {
    return
  }
  var walk func(*shimast.Node)
  walk = func(n *shimast.Node) {
    if n == nil {
      return
    }
    if n != body && isFunctionLikeKind(n) || n.Kind == shimast.KindPropertyDeclaration {
      walk(n.Name())
      return
    }
    if n.Kind == shimast.KindClassStaticBlockDeclaration {
      return
    }
    visit(n)
    n.ForEachChild(func(child *shimast.Node) bool {
      walk(child)
      return false
    })
  }
  walk(body)
}

// preferObjectSpread reports `Object.assign` calls whose target is an object
// literal, which `{ ...a, ...b }` spells as well. Nobody else holds such a
// target. A call that changes an object the program already has stays, and so
// does one with an accessor in a literal, which the two forms treat differently.
// https://eslint.org/docs/latest/rules/prefer-object-spread
type preferObjectSpread struct{}

func (preferObjectSpread) Name() string { return "prefer-object-spread" }
func (preferObjectSpread) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (preferObjectSpread) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil || call.Arguments == nil {
    return
  }
  obj, method, ok := promisePropertyAccessParts(call.Expression)
  if !ok || method != "assign" {
    return
  }
  if readsGlobal(ctx, obj, "Object") == "" {
    return
  }
  arguments := call.Arguments.Nodes
  if len(arguments) == 0 || stripParens(arguments[0]).Kind != shimast.KindObjectLiteralExpression {
    return
  }
  if len(arguments) == 1 {
    ctx.Report(node, "Use the object literal without `Object.assign`.")
    return
  }
  for i, argument := range arguments {
    // `...sources` holds any number of objects, which no object literal can spread.
    if argument.Kind == shimast.KindSpreadElement || objectLiteralHasAccessor(stripParens(argument)) {
      return
    }
    // Copying a `__proto__` and writing one in the literal set different things.
    if i > 0 && objectProperty(stripParens(argument), "__proto__") != nil {
      return
    }
  }
  ctx.Report(node, "Prefer object spread `{ ...a, ...b }` over `Object.assign({}, a, b)`.")
}

// objectLiteralHasAccessor reports whether node is an object literal with a
// getter or a setter.
func objectLiteralHasAccessor(node *shimast.Node) bool {
  return node.Kind == shimast.KindObjectLiteralExpression &&
    slices.ContainsFunc(node.Properties(), func(property *shimast.Node) bool {
      return property.Kind == shimast.KindGetAccessor || property.Kind == shimast.KindSetAccessor
    })
}

// objectLiteralIsEmpty reports whether node is the literal `{}` (no
// properties, no shorthand assignments, no spreads).
func objectLiteralIsEmpty(node *shimast.Node) bool {
  if node == nil || node.Kind != shimast.KindObjectLiteralExpression {
    return false
  }
  lit := node.AsObjectLiteralExpression()
  if lit == nil || lit.Properties == nil {
    return true
  }
  return len(lit.Properties.Nodes) == 0
}

// getterReturn reports a `get` accessor whose body completes without
// returning a value. The runtime returns `undefined` from such a
// getter; in practice that is always a bug — the caller expects the
// property to have a value. The `get` of a property descriptor is a getter, too.
// https://eslint.org/docs/latest/rules/getter-return
type getterReturn struct{}

func (getterReturn) Name() string { return "getter-return" }
func (getterReturn) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindGetAccessor, shimast.KindPropertyAssignment, shimast.KindMethodDeclaration}
}
func (getterReturn) Check(ctx *Context, node *shimast.Node) {
  getter := node
  if node.Kind != shimast.KindGetAccessor {
    getter = descriptorFunction(ctx, node, "get")
  }
  if getter == nil {
    return
  }
  // An arrow function without a block returns its expression.
  if body := getter.Body(); body != nil && body.Kind == shimast.KindBlock && getterMayReturnUndefined(body) {
    ctx.Report(node, "Getter must return a value.")
  }
}

// descriptorFunction returns the function that member, a property or a method,
// gives a property descriptor as its `get` or `set`, or nil.
func descriptorFunction(ctx *Context, member *shimast.Node, key string) *shimast.Node {
  if member.Parent.Kind != shimast.KindObjectLiteralExpression || !namesKey(member.Name(), key) {
    return nil
  }
  function := member
  if member.Kind == shimast.KindPropertyAssignment {
    function = stripParens(member.Initializer())
    if function == nil || function.Kind != shimast.KindFunctionExpression && function.Kind != shimast.KindArrowFunction {
      return nil
    }
  }
  if !isPropertyDescriptor(ctx, member.Parent) {
    return nil
  }
  return function
}

// isPropertyDescriptor reports whether an object literal describes a property:
// it is the third argument of `Object.defineProperty` or
// `Reflect.defineProperty`, or a value in the second one of
// `Object.defineProperties` or `Object.create`.
func isPropertyDescriptor(ctx *Context, object *shimast.Node) bool {
  value, property := outsideWrappers(object)
  if isGlobalMethodArgument(ctx, value, 2, "Object", "defineProperty") ||
    isGlobalMethodArgument(ctx, value, 2, "Reflect", "defineProperty") {
    return true
  }
  if property.Kind != shimast.KindPropertyAssignment || property.Parent.Kind != shimast.KindObjectLiteralExpression {
    return false
  }
  descriptors, _ := outsideWrappers(property.Parent)
  return isGlobalMethodArgument(ctx, descriptors, 1, "Object", "defineProperties") ||
    isGlobalMethodArgument(ctx, descriptors, 1, "Object", "create")
}

// isGlobalMethodArgument reports whether node is the argument at index of a call
// of a method of the global named object.
func isGlobalMethodArgument(ctx *Context, node *shimast.Node, index int, object, method string) bool {
  call := node.Parent
  if call == nil || call.Kind != shimast.KindCallExpression {
    return false
  }
  arguments := call.Arguments()
  return index < len(arguments) && arguments[index] == node &&
    readsGlobalMember(ctx, call.Expression(), object, method)
}

// noNewSymbol reports `new Symbol(...)`. `Symbol` is a function but not
// a constructor; calling it with `new` throws a TypeError at runtime.
// https://eslint.org/docs/latest/rules/no-new-symbol — the upstream
// rule has been renamed `no-new-native-nonconstructor` but kept as an
// alias; we expose the legacy name because it remains the more readable
// pointer for this specific check.
type noNewSymbol struct{}

func (noNewSymbol) Name() string { return "no-new-symbol" }
func (noNewSymbol) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression}
}
func (noNewSymbol) Check(ctx *Context, node *shimast.Node) {
  ne := node.AsNewExpression()
  if ne == nil {
    return
  }
  if callee := stripParens(ne.Expression); identifierText(callee) == "Symbol" && namesGlobal(ctx, callee) {
    ctx.Report(node, "`Symbol` cannot be called with `new`.")
  }
}

// noConstructorReturn reports a constructor body that contains a
// `return X;` statement (i.e., the return statement carries a value).
// The returned value is ignored when the constructor is invoked with
// `new` unless it happens to be an object; relying on that behavior is
// always a misunderstanding of the constructor protocol.
// https://eslint.org/docs/latest/rules/no-constructor-return
type noConstructorReturn struct{}

func (noConstructorReturn) Name() string { return "no-constructor-return" }
func (noConstructorReturn) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindConstructor}
}
func (noConstructorReturn) Check(ctx *Context, node *shimast.Node) {
  ctor := node.AsConstructorDeclaration()
  if ctor == nil || ctor.Body == nil {
    return
  }
  walkConstructorBody(ctor.Body, func(child *shimast.Node) {
    if child == nil || child.Kind != shimast.KindReturnStatement {
      return
    }
    ret := child.AsReturnStatement()
    if ret != nil && ret.Expression != nil {
      ctx.Report(child, "Class constructors should not return a value.")
    }
  })
}

// noUnsafeOptionalChaining reports a use of an optional chain that throws on
// undefined: access or a call after the parentheses that end the chain, `new`,
// a template tag, a spread into an array or call, the right side of `in` and
// `instanceof`, `for-of`, `with`, `extends` and destructuring. Contiguous chains
// such as obj?.foo().bar short-circuit together; parentheses end that protection,
// as in (obj?.foo()).bar.
// Erased TypeScript assertions do not protect an undefined receiver at runtime.
// https://eslint.org/docs/latest/rules/no-unsafe-optional-chaining
type noUnsafeOptionalChaining struct{}

func (noUnsafeOptionalChaining) Name() string { return "no-unsafe-optional-chaining" }
func (noUnsafeOptionalChaining) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindPropertyAccessExpression,
    shimast.KindElementAccessExpression,
    shimast.KindCallExpression,
    shimast.KindNewExpression,
    shimast.KindTaggedTemplateExpression,
    shimast.KindSpreadElement,
    shimast.KindBinaryExpression,
    shimast.KindVariableDeclaration,
    shimast.KindParameter,
    shimast.KindBindingElement,
    shimast.KindForOfStatement,
    shimast.KindWithStatement,
    shimast.KindHeritageClause,
  }
}
func (noUnsafeOptionalChaining) Check(ctx *Context, node *shimast.Node) {
  // Parser propagation marks every contiguous optional-chain segment, even
  // segments without their own question-dot token. Parentheses end it.
  if node.Flags&shimast.NodeFlagsOptionalChain != 0 {
    return
  }
  var receiver *shimast.Node
  switch node.Kind {
  case shimast.KindPropertyAccessExpression:
    access := node.AsPropertyAccessExpression()
    if access == nil {
      return
    }
    // If this access is itself optional, the chain continues — safe.
    if access.QuestionDotToken != nil {
      return
    }
    receiver = access.Expression
  case shimast.KindElementAccessExpression:
    access := node.AsElementAccessExpression()
    if access == nil {
      return
    }
    if access.QuestionDotToken != nil {
      return
    }
    receiver = access.Expression
  case shimast.KindCallExpression:
    call := node.AsCallExpression()
    if call == nil {
      return
    }
    if call.QuestionDotToken != nil {
      return
    }
    receiver = call.Expression
  default:
    if value := optionalChainForbiddenOperand(node); receiverEndsWithOptionalChain(value) {
      ctx.Report(value, "Unsafe use of an optional chain, which throws when the chain ends in undefined.")
    }
    return
  }
  if receiverEndsWithOptionalChain(receiver) {
    ctx.Report(node, "Unsafe access after an optional chain — continue the chain with `?.` or check for nullish above.")
  }
}

// optionalChainForbiddenOperand returns the operand of node that must not be
// undefined, or nil when node accepts any value.
func optionalChainForbiddenOperand(node *shimast.Node) *shimast.Node {
  switch node.Kind {
  case shimast.KindNewExpression:
    return node.AsNewExpression().Expression
  case shimast.KindTaggedTemplateExpression:
    return node.AsTaggedTemplateExpression().Tag
  case shimast.KindSpreadElement:
    return node.AsSpreadElement().Expression
  case shimast.KindForOfStatement:
    return node.AsForInOrOfStatement().Expression
  case shimast.KindWithStatement:
    return node.AsWithStatement().Expression
  case shimast.KindVariableDeclaration, shimast.KindParameter, shimast.KindBindingElement:
    // An array hole is a binding element without a name.
    if name := node.Name(); name != nil && name.Kind != shimast.KindIdentifier {
      return node.Initializer()
    }
  case shimast.KindBinaryExpression:
    expression := node.AsBinaryExpression()
    switch expression.OperatorToken.Kind {
    case shimast.KindInKeyword, shimast.KindInstanceOfKeyword:
      return expression.Right
    case shimast.KindEqualsToken:
      switch stripParens(expression.Left).Kind {
      case shimast.KindObjectLiteralExpression, shimast.KindArrayLiteralExpression:
        return expression.Right
      }
    }
  case shimast.KindHeritageClause:
    clause := node.AsHeritageClause()
    if clause.Token == shimast.KindExtendsKeyword && clause.Types != nil && len(clause.Types.Nodes) != 0 {
      if base := clause.Types.Nodes[0]; base.Kind == shimast.KindExpressionWithTypeArguments {
        return base.AsExpressionWithTypeArguments().Expression
      }
    }
  }
  return nil
}

// receiverEndsWithOptionalChain recognizes any segment marked by the parser
// as optional-chain continuation, including ordinary links after the first
// question-dot. Parentheses and erased TypeScript assertions are transparent
// to the receiver's undefined result after its chain terminates. So are a
// condition, a comma, `await` and a logical operator that can return the chain;
// `||` and `??` replace an undefined left side.
func receiverEndsWithOptionalChain(node *shimast.Node) bool {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindPropertyAccessExpression:
    access := node.AsPropertyAccessExpression()
    return access != nil && node.Flags&shimast.NodeFlagsOptionalChain != 0
  case shimast.KindElementAccessExpression:
    access := node.AsElementAccessExpression()
    return access != nil && node.Flags&shimast.NodeFlagsOptionalChain != 0
  case shimast.KindCallExpression:
    call := node.AsCallExpression()
    return call != nil && node.Flags&shimast.NodeFlagsOptionalChain != 0
  case shimast.KindAwaitExpression:
    return receiverEndsWithOptionalChain(node.AsAwaitExpression().Expression)
  case shimast.KindConditionalExpression:
    conditional := node.AsConditionalExpression()
    return receiverEndsWithOptionalChain(conditional.WhenTrue) || receiverEndsWithOptionalChain(conditional.WhenFalse)
  case shimast.KindBinaryExpression:
    expression := node.AsBinaryExpression()
    switch expression.OperatorToken.Kind {
    case shimast.KindAmpersandAmpersandToken:
      return receiverEndsWithOptionalChain(expression.Left) || receiverEndsWithOptionalChain(expression.Right)
    case shimast.KindBarBarToken, shimast.KindQuestionQuestionToken, shimast.KindCommaToken:
      return receiverEndsWithOptionalChain(expression.Right)
    }
  }
  return false
}

// preferObjectHasOwn reports calls of the form
// `Object.prototype.hasOwnProperty.call(obj, key)` and suggests the
// `Object.hasOwn(obj, key)` shorthand introduced in ES2022. The new
// helper is shorter, less error-prone (no chance of a redefined
// `hasOwnProperty` on the host object), and matches the form linters
// elsewhere recommend.
// https://eslint.org/docs/latest/rules/prefer-object-has-own
type preferObjectHasOwn struct{}

func (preferObjectHasOwn) Name() string { return "prefer-object-has-own" }
func (preferObjectHasOwn) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (preferObjectHasOwn) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Expression == nil {
    return
  }
  // Pattern: Object.prototype.hasOwnProperty.call(obj, key), where `Object` and
  // `{}` inherit the same method.
  outer, method, ok := promisePropertyAccessParts(call.Expression)
  if !ok || method != "call" {
    return
  }
  inner, name, ok := promisePropertyAccessParts(outer)
  if !ok || name != "hasOwnProperty" {
    return
  }
  inner = stripParens(inner)
  if readsGlobal(ctx, inner, "Object") == "" && !readsGlobalMember(ctx, inner, "Object", "prototype") &&
    !objectLiteralIsEmpty(inner) {
    return
  }
  ctx.Report(node, "Prefer `Object.hasOwn(obj, key)` over `Object.prototype.hasOwnProperty.call(obj, key)`.")
}

// noImplicitCoercion expresses a preference for named conversions over `!!x`,
// `+x`, `-(-x)`, `x * 1`, `x - 0`, empty-string concatenation, and over
// `~s.indexOf(x)` for a comparison. It supplies no automatic edits and does
// not prove equivalent coercion: Number accepts BigInt while unary + throws,
// and String uses a string primitive hint instead of concatenation's default
// hint. Authors must choose the conversion whose behavior they intend.
// https://eslint.org/docs/latest/rules/no-implicit-coercion
type noImplicitCoercion struct{}

func (noImplicitCoercion) Name() string { return "no-implicit-coercion" }
func (noImplicitCoercion) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindPrefixUnaryExpression,
    shimast.KindBinaryExpression,
  }
}
func (noImplicitCoercion) Check(ctx *Context, node *shimast.Node) {
  if node.Kind == shimast.KindPrefixUnaryExpression {
    prefix := node.AsPrefixUnaryExpression()
    operand := stripParens(prefix.Operand)
    switch prefix.Operator {
    case shimast.KindExclamationToken:
      if value := repeatedPrefixOperand(operand, prefix.Operator); value != nil {
        reportImplicitCoercion(ctx, node, conversionCall(ctx, "Boolean", value))
      }
    case shimast.KindMinusToken:
      if value := repeatedPrefixOperand(operand, prefix.Operator); value != nil && !isNumericExpression(ctx, value) {
        reportImplicitCoercion(ctx, node, conversionCall(ctx, "Number", value))
      }
    case shimast.KindPlusToken:
      if !isNumericExpression(ctx, operand) {
        reportImplicitCoercion(ctx, node, conversionCall(ctx, "Number", operand))
      }
    case shimast.KindTildeToken:
      if callsIndexOf(operand) {
        comparison := " !== -1"
        if operand.Flags&shimast.NodeFlagsOptionalChain != 0 {
          // `undefined !== -1` would say that a missing list holds the element.
          comparison = " >= 0"
        }
        reportImplicitCoercion(ctx, node, nodeText(ctx.File, operand)+comparison)
      }
    }
    return
  }
  binary := node.AsBinaryExpression()
  left, right := stripParens(binary.Left), stripParens(binary.Right)
  switch binary.OperatorToken.Kind {
  case shimast.KindAsteriskToken:
    if !isNumberLiteral(right, "1") && !isNumberLiteral(left, "1") || multipliesByFraction(node, right) {
      return
    }
    for _, factor := range [...]*shimast.Node{right, left} {
      // A calculation gives a number already.
      if !isBinaryCalculation(factor) && !isNumericExpression(ctx, factor) {
        reportImplicitCoercion(ctx, node, conversionCall(ctx, "Number", factor))
        return
      }
    }
  case shimast.KindMinusToken:
    if isNumberLiteral(right, "0") && !isNumericExpression(ctx, left) {
      reportImplicitCoercion(ctx, node, conversionCall(ctx, "Number", left))
    }
  case shimast.KindPlusToken:
    // Joining an empty string to another string converts nothing.
    if isEmptyStringLiteral(left) && !isStringExpression(ctx, right) {
      reportImplicitCoercion(ctx, node, conversionCall(ctx, "String", right))
    } else if isEmptyStringLiteral(right) && !isStringExpression(ctx, left) {
      reportImplicitCoercion(ctx, node, conversionCall(ctx, "String", left))
    }
  case shimast.KindPlusEqualsToken:
    if isEmptyStringLiteral(right) {
      target := nodeText(ctx.File, left)
      reportImplicitCoercion(ctx, node, target+" = String("+target+")")
    }
  }
}

func reportImplicitCoercion(ctx *Context, node *shimast.Node, recommendation string) {
  ctx.Report(node, "Unexpected implicit coercion encountered. Use `"+recommendation+"` instead.")
}

// conversionCall spells the call that converts value by name. A comma expression
// keeps parentheses, because its commas would part arguments.
func conversionCall(ctx *Context, name string, value *shimast.Node) string {
  text := nodeText(ctx.File, value)
  if value.Kind == shimast.KindBinaryExpression &&
    value.AsBinaryExpression().OperatorToken.Kind == shimast.KindCommaToken {
    text = "(" + text + ")"
  }
  return name + "(" + text + ")"
}

// repeatedPrefixOperand returns what node applies the operator to, or nil when
// node is another expression.
func repeatedPrefixOperand(node *shimast.Node, operator shimast.Kind) *shimast.Node {
  if node == nil || node.Kind != shimast.KindPrefixUnaryExpression {
    return nil
  }
  if prefix := node.AsPrefixUnaryExpression(); prefix.Operator == operator {
    return stripParens(prefix.Operand)
  }
  return nil
}

// callsIndexOf reports whether node calls a method named `indexOf` or
// `lastIndexOf`.
func callsIndexOf(node *shimast.Node) bool {
  if node == nil || node.Kind != shimast.KindCallExpression {
    return false
  }
  member, ok := referenceMemberParts(stripParens(node.Expression()))
  return ok && member.staticKey != nil && !member.private &&
    (*member.staticKey == "indexOf" || *member.staticKey == "lastIndexOf")
}

// multipliesByFraction reports whether node is the `x * 1` of `x * 1 / y`, which
// reads as x times one y-th.
func multipliesByFraction(node, factor *shimast.Node) bool {
  if !isNumberLiteral(factor, "1") || node.Parent.Kind != shimast.KindBinaryExpression {
    return false
  }
  parent := node.Parent.AsBinaryExpression()
  return parent.OperatorToken.Kind == shimast.KindSlashToken && parent.Left == node
}

// isBinaryCalculation reports whether an arithmetic, bitwise or comparing
// operator computes node. A logical operator, an assignment and a comma give one
// of their operands instead.
func isBinaryCalculation(node *shimast.Node) bool {
  return node.Kind == shimast.KindBinaryExpression && yieldsPrimitive(node)
}

// isNumberLiteral reports whether node is the number that text writes shortest.
func isNumberLiteral(node *shimast.Node, text string) bool {
  return node != nil && node.Kind == shimast.KindNumericLiteral && numericLiteralText(node) == text
}

// isNumericExpression reports whether the syntax alone shows a number: a numeric
// literal, or a call of `Number`, `parseInt` or `parseFloat`.
func isNumericExpression(ctx *Context, node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindNumericLiteral:
    return true
  case shimast.KindCallExpression:
    return readsGlobal(ctx, node.Expression(), "Number", "parseInt", "parseFloat") != ""
  }
  return false
}

// isStringExpression reports whether the syntax alone shows a string: a string
// or template literal, or a `String(…)` call.
func isStringExpression(ctx *Context, node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindTemplateExpression:
    return true
  case shimast.KindCallExpression:
    return readsGlobal(ctx, node.Expression(), "String") != ""
  }
  return isStringLikeLiteral(node)
}

// isEmptyStringLiteral reports whether node is an empty string or template
// literal.
func isEmptyStringLiteral(node *shimast.Node) bool {
  return isStringLikeLiteral(node) && stringLiteralText(node) == ""
}

func init() {
  Register(noAwaitInLoop{})
  Register(noConstructorReturn{})
  Register(noDupeClassMembers{})
  Register(noImplicitCoercion{})
  Register(noNewSymbol{})
  Register(noThisBeforeSuper{})
  Register(noUnsafeOptionalChaining{})
  Register(getterReturn{})
  Register(preferObjectHasOwn{})
  Register(preferObjectSpread{})
}
