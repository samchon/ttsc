// Additional AST-only `typescript/*` rules from
// typescript-eslint. Each rule is a small pattern match — no Checker,
// no scope analysis — and corresponds 1:1 with the upstream rule of
// the same name.
//
// Implemented here:
//   - typescript/no-array-for-each
//   - typescript/no-extraneous-class
//   - typescript/no-invalid-void-type
package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// noArrayForEach reports `arr.forEach(...)` calls and suggests
// `for ... of` instead. The for-of form supports early termination
// (`break`/`return`) and `await`, while `forEach` swallows both. The
// rule does not confirm that the receiver is actually an array: it reads the
// call as `unicorn/no-array-for-each` does. typescript-eslint has no such rule.
type noArrayForEach struct{}

func (noArrayForEach) Name() string { return "typescript/no-array-for-each" }
func (noArrayForEach) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (noArrayForEach) Check(ctx *Context, node *shimast.Node) {
  if iteratesItsReceiver(node) {
    ctx.Report(node, "Prefer `for ... of` over `Array.forEach()` — `forEach` does not support `await` or `break`.")
  }
}

// noExtraneousClass reports class declarations that exist purely as a
// namespace for static members or are entirely empty. A namespace
// import or a plain function is almost always clearer than `class Util
// { static foo() { … } }`, and the class adds a layer of indirection
// without providing any instance behavior.
// https://typescript-eslint.io/rules/no-extraneous-class/
//
// Trigger:
//   - the class has no `extends` heritage,
//   - no constructor with a non-empty body or a parameter property, and
//   - every member is `static`, a static block included (or the class has no
//     members at all).
type noExtraneousClass struct{}

func (noExtraneousClass) Name() string { return "typescript/no-extraneous-class" }
func (noExtraneousClass) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindClassDeclaration, shimast.KindClassExpression}
}
func (noExtraneousClass) Check(ctx *Context, node *shimast.Node) {
  if classExtendsAnother(node) {
    return
  }
  if classImplementsAnInterface(node) {
    return
  }
  members := classMembers(node)
  if len(members) == 0 {
    ctx.Report(node, "Empty class — prefer a plain function or namespace.")
    return
  }
  hasInstanceMember := false
  hasNonTrivialConstructor := false
  for _, member := range members {
    switch member.Kind {
    case shimast.KindConstructor:
      if body := member.Body(); body != nil && len(body.Statements()) > 0 {
        hasNonTrivialConstructor = true
      }
      // A parameter property is an instance member.
      hasInstanceMember = hasInstanceMember || slices.ContainsFunc(member.Parameters(), isParameterProperty)
      continue
    case shimast.KindClassStaticBlockDeclaration, shimast.KindSemicolonClassElement:
      continue
    }
    if !hasModifier(member, shimast.KindStaticKeyword) {
      hasInstanceMember = true
      break
    }
  }
  if !hasInstanceMember && !hasNonTrivialConstructor {
    ctx.Report(node, "Class only declares static members — prefer a namespace or top-level functions.")
  }
}

// classImplementsAnInterface reports whether the class has an
// `implements …` heritage clause. Classes that implement an interface
// are intentionally polymorphic at runtime, so noExtraneousClass
// should not fire on them.
func classImplementsAnInterface(class *shimast.Node) bool {
  var clauses *shimast.NodeList
  if class.Kind == shimast.KindClassDeclaration {
    clauses = class.AsClassDeclaration().HeritageClauses
  } else {
    clauses = class.AsClassExpression().HeritageClauses
  }
  return clauses != nil && slices.ContainsFunc(clauses.Nodes, func(clause *shimast.Node) bool {
    return clause.AsHeritageClause().Token == shimast.KindImplementsKeyword
  })
}

// noInvalidVoidType reports a `void` type where no value is returned: of a
// variable, a parameter, a property, or in a union such as `string | void`,
// which is almost always a confusion with `undefined`.
// https://typescript-eslint.io/rules/no-invalid-void-type/
//
// Allowed positions, by the defaults of the original rule:
//   - the return type of a function or signature;
//   - a type argument, as in `Promise<void>` and `new Set<void>()`, but not that
//     of a call, and the default of a type parameter;
//   - a union with `never` and generics of `void` alone;
//   - a union in the return type of an overload implementation.
type noInvalidVoidType struct{}

func (noInvalidVoidType) Name() string { return "typescript/no-invalid-void-type" }
func (noInvalidVoidType) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVoidKeyword}
}
func (noInvalidVoidType) Check(ctx *Context, node *shimast.Node) {
  // The `void` keyword shows up both as a type node and as the unary
  // `void X` expression operator. Filter by parent kind — the
  // expression operator's parent is VoidExpression, not a type position.
  if node.Parent.Kind == shimast.KindVoidExpression || isValidVoidPosition(node) {
    return
  }
  ctx.Report(node, "`void` is only valid as the return type annotation of a function or as a type argument.")
}

// isValidVoidPosition reports whether a `void` type node stands where the type
// has a meaning.
func isValidVoidPosition(node *shimast.Node) bool {
  for node.Parent.Kind == shimast.KindParenthesizedType {
    node = node.Parent
  }
  parent := node.Parent
  switch parent.Kind {
  case shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
    shimast.KindMethodDeclaration,
    shimast.KindMethodSignature,
    shimast.KindConstructor,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
    shimast.KindCallSignature,
    shimast.KindConstructSignature,
    shimast.KindFunctionType,
    shimast.KindConstructorType,
    shimast.KindIndexSignature:
    return parent.Type() == node
  case shimast.KindTypeReference,
    shimast.KindExpressionWithTypeArguments,
    shimast.KindImportType,
    shimast.KindTypeQuery,
    shimast.KindNewExpression:
    // A type argument. That of a call passes `void` to a function instead of
    // naming a type, so it is not in the list.
    return true
  case shimast.KindTypeParameter:
    return parent.AsTypeParameterDeclaration().DefaultType == node
  case shimast.KindUnionType:
    return !slices.ContainsFunc(parent.AsUnionTypeNode().Types.Nodes, isNoVoidLikeConstituent) ||
      returnsForOverloads(parent)
  }
  return false
}

// isNoVoidLikeConstituent reports whether a member of a union is a value beside
// `void`, and neither `void`, `never` nor a generic of `void`.
func isNoVoidLikeConstituent(member *shimast.Node) bool {
  switch member.Kind {
  case shimast.KindVoidKeyword, shimast.KindNeverKeyword:
    return false
  case shimast.KindTypeReference:
    arguments := member.AsTypeReferenceNode().TypeArguments
    return arguments == nil || !slices.ContainsFunc(arguments.Nodes, func(argument *shimast.Node) bool {
      return argument.Kind == shimast.KindVoidKeyword
    })
  }
  return true
}

// returnsForOverloads reports whether the type stands in the return type of a
// function that implements overloads: it must cover the results of all of them.
func returnsForOverloads(node *shimast.Node) bool {
  fn := node.Parent
  for fn != nil && !isFunctionLikeKind(fn) {
    fn = fn.Parent
  }
  if fn == nil || fn.Body() == nil || fn.Type() == nil || !nodeHolds(fn.Type(), node) ||
    fn.Kind != shimast.KindFunctionDeclaration && fn.Kind != shimast.KindMethodDeclaration {
    return false
  }
  overloaded := false
  fn.Parent.ForEachChild(func(sibling *shimast.Node) bool {
    overloaded = sibling.Kind == fn.Kind && sibling.Body() == nil && identifierText(fn.Name()) != "" &&
      identifierText(sibling.Name()) == identifierText(fn.Name()) &&
      hasModifier(sibling, shimast.KindStaticKeyword) == hasModifier(fn, shimast.KindStaticKeyword)
    return overloaded
  })
  return overloaded
}

// explicitMemberAccessibility requires every class member declaration
// to carry a `public` / `private` / `protected` modifier. Implicit
// public is permitted by TypeScript but obscures intent — explicit
// keywords make the encapsulation contract self-documenting and
// catch the common bug of "I forgot to make this private."
// https://typescript-eslint.io/rules/explicit-member-accessibility/
//
// Class fields whose name starts with `#` are exempt — the private
// hash already carries the same meaning. A constructor is a member like the
// others, and so is a parameter that `readonly` or `override` makes a property.
type explicitMemberAccessibility struct{}

func (explicitMemberAccessibility) Name() string {
  return "typescript/explicit-member-accessibility"
}
func (explicitMemberAccessibility) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindMethodDeclaration,
    shimast.KindPropertyDeclaration,
    shimast.KindGetAccessor,
    shimast.KindSetAccessor,
    shimast.KindConstructor,
  }
}
func (explicitMemberAccessibility) Check(ctx *Context, node *shimast.Node) {
  // Skip non-class-scoped members.
  parent := node.Parent
  if parent.Kind != shimast.KindClassDeclaration && parent.Kind != shimast.KindClassExpression {
    return
  }
  // Skip private hash identifiers.
  if name := node.Name(); name != nil && name.Kind == shimast.KindPrivateIdentifier {
    return
  }
  const message = "Class member is missing an explicit accessibility modifier (`public`, `private`, or `protected`)."
  if !classMemberHasAccessibility(node) {
    ctx.Report(node, message)
  }
  if node.Kind == shimast.KindConstructor {
    for _, parameter := range node.Parameters() {
      if isParameterProperty(parameter) && !classMemberHasAccessibility(parameter) {
        ctx.Report(parameter, message)
      }
    }
  }
}

// classMemberHasAccessibility reports whether the member carries an
// explicit `public` / `private` / `protected` modifier.
func classMemberHasAccessibility(node *shimast.Node) bool {
  return node.ModifierFlags()&(shimast.ModifierFlagsPublic|shimast.ModifierFlagsPrivate|shimast.ModifierFlagsProtected) != 0
}

// consistentGenericConstructors reports the redundant pattern where a
// variable is annotated with a generic type AND the same generic
// arguments are repeated on the constructor call:
//
//  const m: Map<string, number> = new Map<string, number>();
//
// One of the two type-argument lists is enough. The upstream default
// prefers the constructor form; the annotation form is also valid but
// stating both is noise. An annotation with another name or other arguments
// widens the value on purpose and repeats nothing.
// https://typescript-eslint.io/rules/consistent-generic-constructors/
type consistentGenericConstructors struct{}

func (consistentGenericConstructors) Name() string {
  return "typescript/consistent-generic-constructors"
}
func (consistentGenericConstructors) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindVariableDeclaration}
}
func (consistentGenericConstructors) Check(ctx *Context, node *shimast.Node) {
  decl := node.AsVariableDeclaration()
  if decl.Type == nil || decl.Initializer == nil {
    return
  }
  if decl.Type.Kind != shimast.KindTypeReference {
    return
  }
  typeRef := decl.Type.AsTypeReferenceNode()
  if typeRef.TypeArguments == nil {
    return
  }
  initializer := stripParens(decl.Initializer)
  if initializer.Kind != shimast.KindNewExpression {
    return
  }
  ne := initializer.AsNewExpression()
  if ne.TypeArguments == nil ||
    nodeText(ctx.File, typeRef.TypeName) != nodeText(ctx.File, ne.Expression) ||
    !slices.EqualFunc(typeRef.TypeArguments.Nodes, ne.TypeArguments.Nodes, func(left, right *shimast.Node) bool {
      return nodeText(ctx.File, left) == nodeText(ctx.File, right)
    }) {
    return
  }
  ctx.Report(initializer, "Redundant generic arguments — the annotation already pins the type parameters; drop them from the constructor or vice versa.")
}

// preferNumericLiterals reports `parseInt(literal, radix)` and
// `Number.parseInt(literal, radix)` calls that could be written as an ES2015+
// numeric literal (binary `0b…`, octal `0o…`, hex `0x…`). The literal form is
// shorter, type-safe, and not subject to runtime radix mismatches.
// https://eslint.org/docs/latest/rules/prefer-numeric-literals
type preferNumericLiterals struct{}

func (preferNumericLiterals) Name() string { return "prefer-numeric-literals" }
func (preferNumericLiterals) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (preferNumericLiterals) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  args := call.Arguments.Nodes
  if len(args) != 2 {
    return
  }
  first, radix := stripParens(args[0]), stripParens(args[1])
  if first.Kind != shimast.KindStringLiteral && first.Kind != shimast.KindNoSubstitutionTemplateLiteral ||
    radix.Kind != shimast.KindNumericLiteral {
    return
  }
  switch numericLiteralText(radix) {
  case "2", "8", "16":
    if readsGlobal(ctx, call.Expression, "parseInt") != "" || readsGlobalMember(ctx, call.Expression, "Number", "parseInt") {
      ctx.Report(node, "Use a numeric literal (`0b…` / `0o…` / `0x…`) instead of `parseInt(\""+stringLiteralText(first)+"\", "+numericLiteralText(radix)+")`.")
    }
  }
}

func init() {
  Register(noArrayForEach{})
  Register(noExtraneousClass{})
  Register(noInvalidVoidType{})
  Register(explicitMemberAccessibility{})
  Register(consistentGenericConstructors{})
  Register(preferNumericLiterals{})
}
