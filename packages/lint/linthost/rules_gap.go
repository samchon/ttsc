// Miscellaneous rules that cover the gap between the core ESLint
// "Possible Problems" list and the @typescript-eslint strict/stylistic
// presets: empty static blocks, setter returns, unused labels, dynamic
// delete, nullish-coalescing with non-null assertions, unnecessary type
// constraints, unsafe built-in types, wrapper object types, non-literal enum
// members, type-assertion style, type definition style, dot notation, and
// unsafe declaration merging. Only dot notation asks for types.
// Each rule is registered in init() at the bottom of the file.
package linthost

import (
  "path/filepath"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimchecker "github.com/microsoft/typescript-go/shim/checker"
  shimcore "github.com/microsoft/typescript-go/shim/core"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// noEmptyStaticBlock: `class C { static {} }` has no effect.
// ESLint recommended: https://eslint.org/docs/latest/rules/no-empty-static-block
type noEmptyStaticBlock struct{}

func (noEmptyStaticBlock) Name() string { return "no-empty-static-block" }
func (noEmptyStaticBlock) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindClassStaticBlockDeclaration}
}
func (noEmptyStaticBlock) Check(ctx *Context, node *shimast.Node) {
  block := node.AsClassStaticBlockDeclaration()
  if block == nil || block.Body == nil {
    return
  }
  body := block.Body.AsBlock()
  if body == nil || body.Statements != nil && len(body.Statements.Nodes) != 0 {
    return
  }
  if !emptyBracedBodyHasComment(ctx.File, block.Body) {
    ctx.Report(block.Body, "Unexpected empty static block.")
  }
}

// noSetterReturn: setters must not return a value.
// ESLint recommended: https://eslint.org/docs/latest/rules/no-setter-return
type noSetterReturn struct{}

func (noSetterReturn) Name() string { return "no-setter-return" }
func (noSetterReturn) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindReturnStatement, shimast.KindArrowFunction}
}
func (noSetterReturn) Check(ctx *Context, node *shimast.Node) {
  const message = "Setter should not return a value."
  if node.Kind == shimast.KindArrowFunction {
    // An arrow function without a block returns its expression.
    if body := node.Body(); body != nil && body.Kind != shimast.KindBlock && isSetterFunction(ctx, node) {
      ctx.Report(body, message)
    }
    return
  }
  if ret := node.AsReturnStatement(); ret == nil || ret.Expression == nil {
    return
  }
  // The nearest function decides, so the return of a nested callback is its own.
  function := node.Parent
  for function != nil && !isFunctionLikeKind(function) {
    function = function.Parent
  }
  if function != nil && isSetterFunction(ctx, function) {
    ctx.Report(node, message)
  }
}

// isSetterFunction reports whether a function sets a property: as an accessor,
// or as the `set` of a property descriptor.
func isSetterFunction(ctx *Context, function *shimast.Node) bool {
  switch function.Kind {
  case shimast.KindSetAccessor:
    return true
  case shimast.KindMethodDeclaration:
    return descriptorFunction(ctx, function, "set") == function
  case shimast.KindFunctionExpression, shimast.KindArrowFunction:
    _, member := outsideWrappers(function)
    return member != nil && member.Kind == shimast.KindPropertyAssignment &&
      descriptorFunction(ctx, member, "set") == function
  }
  return false
}

// noUnusedLabels: a label is useful only when a break/continue targets it.
// ESLint recommended: https://eslint.org/docs/latest/rules/no-unused-labels
type noUnusedLabels struct{}

func (noUnusedLabels) Name() string           { return "no-unused-labels" }
func (noUnusedLabels) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindLabeledStatement} }
func (noUnusedLabels) Check(ctx *Context, node *shimast.Node) {
  stmt := node.AsLabeledStatement()
  if stmt == nil || stmt.Label == nil {
    return
  }
  label := identifierText(stmt.Label)
  if label == "" {
    return
  }
  if !jumpsToLabel(stmt.Statement, label) {
    ctx.Report(stmt.Label, "Label '"+label+"' is defined but never used.")
  }
}

// jumpsToLabel reports whether node holds a `break` or `continue` that names
// label. No jump leaves a function or a static block, so a label of the same
// name in there is another one.
func jumpsToLabel(node *shimast.Node, label string) bool {
  if node == nil || isFunctionLikeKind(node) {
    return false
  }
  switch node.Kind {
  case shimast.KindClassStaticBlockDeclaration:
    return false
  case shimast.KindBreakStatement:
    return identifierText(node.AsBreakStatement().Label) == label
  case shimast.KindContinueStatement:
    return identifierText(node.AsContinueStatement().Label) == label
  }
  return node.ForEachChild(func(child *shimast.Node) bool { return jumpsToLabel(child, label) })
}

// noDynamicDelete: avoid deleting properties through dynamic keys.
// typescript-eslint strict: https://typescript-eslint.io/rules/no-dynamic-delete/
type noDynamicDelete struct{}

func (noDynamicDelete) Name() string           { return "typescript/no-dynamic-delete" }
func (noDynamicDelete) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindDeleteExpression} }
func (noDynamicDelete) Check(ctx *Context, node *shimast.Node) {
  del := node.AsDeleteExpression()
  if del == nil {
    return
  }
  target := stripParens(del.Expression)
  if target == nil || target.Kind != shimast.KindElementAccessExpression {
    return
  }
  access := target.AsElementAccessExpression()
  if access == nil || isStaticPropertyKey(access.ArgumentExpression) {
    return
  }
  ctx.Report(node, "Do not delete dynamically computed property keys.")
}

// isStaticPropertyKey reports whether node is a literal key that can
// appear in a delete expression without triggering noDynamicDelete:
// string literals, no-substitution template literals, and numeric literals,
// also negative ones.
func isStaticPropertyKey(node *shimast.Node) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindStringLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindNumericLiteral:
    return true
  case shimast.KindPrefixUnaryExpression:
    prefix := node.AsPrefixUnaryExpression()
    operand := stripParens(prefix.Operand)
    return prefix.Operator == shimast.KindMinusToken && operand != nil &&
      operand.Kind == shimast.KindNumericLiteral
  }
  return false
}

// noNonNullAssertedNullishCoalescing: `foo! ?? bar` is contradictory. It is not
// for a variable without a value so far, which only the assertion lets it read.
// typescript-eslint strict: https://typescript-eslint.io/rules/no-non-null-asserted-nullish-coalescing/
type noNonNullAssertedNullishCoalescing struct{}

func (noNonNullAssertedNullishCoalescing) Name() string {
  return "typescript/no-non-null-asserted-nullish-coalescing"
}
func (noNonNullAssertedNullishCoalescing) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}
func (noNonNullAssertedNullishCoalescing) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil || expr.OperatorToken.Kind != shimast.KindQuestionQuestionToken {
    return
  }
  if left := stripParens(expr.Left); left != nil && left.Kind == shimast.KindNonNullExpression &&
    !readsBeforeValue(ctx, left.Expression()) {
    ctx.Report(left, "Nullish coalescing is unnecessary after a non-null assertion.")
  }
}

// readsBeforeValue reports whether node reads a variable that neither its
// declaration nor a write in front of node gives a value.
func readsBeforeValue(ctx *Context, node *shimast.Node) bool {
  if node.Kind != shimast.KindIdentifier {
    return false
  }
  binding := lexicalScopesOf(ctx, node).bindingOf(node)
  if binding == nil || !startsUndefined(binding.declaration) || isAmbientDeclaration(binding.declaration) ||
    binding.declaration.AsVariableDeclaration().ExclamationToken != nil {
    return false
  }
  for _, write := range writesTo(ctx, binding) {
    if write.End() <= node.Pos() {
      return false
    }
  }
  return true
}

// noUnnecessaryTypeConstraint: `<T extends any>` / `<T extends unknown>` in a
// type parameter list. The parser makes two more type parameters, and neither
// has a constraint to spare. `any` in `{ [K in any]: X }` is the set of keys.
// `unknown` in `Box<infer U extends unknown>` keeps the constraint of `Box`
// from `U`.
// typescript-eslint recommended: https://typescript-eslint.io/rules/no-unnecessary-type-constraint/
type noUnnecessaryTypeConstraint struct{}

func (noUnnecessaryTypeConstraint) Name() string { return "typescript/no-unnecessary-type-constraint" }
func (noUnnecessaryTypeConstraint) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindTypeParameter}
}
func (noUnnecessaryTypeConstraint) Check(ctx *Context, node *shimast.Node) {
  param := node.AsTypeParameterDeclaration()
  if param == nil || param.Constraint == nil {
    return
  }
  if node.Parent.Kind == shimast.KindMappedType || node.Parent.Kind == shimast.KindInferType {
    return
  }
  if param.Constraint.Kind != shimast.KindAnyKeyword && param.Constraint.Kind != shimast.KindUnknownKeyword {
    return
  }
  message := "Constraining a type parameter to any or unknown is unnecessary."
  // Delete the entire ` extends any|unknown` clause by spanning from the
  // end of the parameter's name to the end of the constraint node.
  name := param.Name()
  if name == nil {
    ctx.Report(param.Constraint, message)
    return
  }
  replacement := ""
  if requiresGenericArrowDisambiguation(ctx, node, param) {
    replacement = ","
  }
  edit := TextEdit{Pos: name.End(), End: param.Constraint.End(), Text: replacement}
  if hasCommentBetween(ctx.File.Text(), edit.Pos, edit.End) {
    ctx.ReportSuggestion(
      param.Constraint,
      message,
      "Remove the constraint, discarding the comment inside it.",
      edit,
    )
    return
  }
  ctx.ReportFix(param.Constraint, message, edit)
}

// requiresGenericArrowDisambiguation reports whether deleting a redundant
// constraint would leave a single generic arrow looking like JSX or another
// reserved generic declaration. TypeScript-ESLint uses this same extension
// boundary for TSX and the explicit Node module source modes.
func requiresGenericArrowDisambiguation(
  ctx *Context,
  node *shimast.Node,
  param *shimast.TypeParameterDeclaration,
) bool {
  if ctx == nil || ctx.File == nil || node == nil || param == nil ||
    node.Parent == nil || node.Parent.Kind != shimast.KindArrowFunction {
    return false
  }
  requiresDisambiguation := ctx.File.ScriptKind == shimcore.ScriptKindTSX
  if !requiresDisambiguation {
    switch strings.ToLower(filepath.Ext(string(ctx.File.FileName()))) {
    case ".mts", ".cts":
      requiresDisambiguation = true
    }
  }
  if !requiresDisambiguation {
    return false
  }
  typeParameters := node.Parent.TypeParameterList()
  return typeParameters != nil &&
    len(typeParameters.Nodes) == 1 &&
    typeParameters.Nodes[0] == node &&
    !typeParameters.HasTrailingComma() &&
    param.DefaultType == nil
}

// noUnsafeFunctionType: `Function` accepts any callable shape.
// typescript-eslint recommended: https://typescript-eslint.io/rules/no-unsafe-function-type/
type noUnsafeFunctionType struct{}

func (noUnsafeFunctionType) Name() string { return "typescript/no-unsafe-function-type" }
func (noUnsafeFunctionType) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindTypeReference, shimast.KindExpressionWithTypeArguments}
}
func (noUnsafeFunctionType) Check(ctx *Context, node *shimast.Node) {
  if readsGlobalType(node, "Function") == "" {
    return
  }
  ctx.Report(node, "The Function type is unsafe. Use a specific function type instead.")
}

// referencedTypeName returns the name by which a type reference, an
// `implements` clause or the `extends` clause of an interface reads a type. It
// returns nil for the base of a class, which is a value.
func referencedTypeName(node *shimast.Node) *shimast.Node {
  if node.Kind == shimast.KindTypeReference {
    return node.AsTypeReferenceNode().TypeName
  }
  if clause := node.Parent; clause.Kind == shimast.KindHeritageClause &&
    (clause.AsHeritageClause().Token == shimast.KindImplementsKeyword ||
      clause.Parent.Kind == shimast.KindInterfaceDeclaration) {
    return node.Expression()
  }
  return nil
}

// isHeritageType reports whether node is an entry of an `extends` or
// `implements` clause, where only a name can stand: neither `T[]` nor a
// primitive. The parser makes such an entry a type reference like any other.
func isHeritageType(node *shimast.Node) bool {
  return node.Parent != nil && node.Parent.Kind == shimast.KindHeritageClause
}

// noWrapperObjectTypes: prefer primitive type keywords over boxed object
// type names such as `String` and `Boolean`.
// typescript-eslint recommended: https://typescript-eslint.io/rules/no-wrapper-object-types/
type noWrapperObjectTypes struct{}

func (noWrapperObjectTypes) Name() string { return "typescript/no-wrapper-object-types" }
func (noWrapperObjectTypes) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindTypeReference, shimast.KindExpressionWithTypeArguments}
}
func (noWrapperObjectTypes) Check(ctx *Context, node *shimast.Node) {
  typeName := referencedTypeName(node)
  name := identifierText(typeName)
  primitive, ok := wrapperPrimitive(name)
  if !ok {
    return
  }
  message := "Use primitive type keywords instead of wrapper object types."
  // An enclosing scope can introduce its own wrapper name. This AST-local
  // policy also conservatively suppresses reporting beside same-named value or
  // import bindings, without resolving their type meaning.
  if scopeShadowsGlobalType(node, name) {
    return
  }
  // `Object` maps to `object` in ESLint's fix, but the semantics shift
  // enough (boxed object vs lower-case object type) that we surface the
  // diagnostic without a fix and leave the rewrite to the author. A heritage
  // clause cannot name a primitive at all.
  if name == "Object" || isHeritageType(node) {
    ctx.Report(node, message)
    return
  }
  pos, end := tokenRange(ctx.File, typeName)
  if pos < 0 {
    ctx.Report(node, message)
    return
  }
  ctx.ReportFix(
    node,
    message,
    TextEdit{Pos: pos, End: end, Text: primitive},
  )
}

// scopeShadowsGlobalType reports whether a scope around the type reference
// `node` binds `name` itself: a type parameter, a class expression's own name,
// or a statement of an enclosing block, namespace or file.
// It classifies syntax, not the referenced type's resolved symbol, and runs
// only for a reference that spells one of the few global names.
func scopeShadowsGlobalType(node *shimast.Node, name string) bool {
  return typeBoundWithin(node, nil, name)
}

// typeBoundWithin is scopeShadowsGlobalType for the scopes inside outer alone.
// Without an outer node the climb ends with the file.
func typeBoundWithin(node, outer *shimast.Node, name string) bool {
  child := node
  for scope := node.Parent; scope != nil && scope != outer; child, scope = scope, scope.Parent {
    var parameters *shimast.NodeList
    switch scope.Kind {
    case shimast.KindConditionalType:
      // Only the true branch sees what the `extends` type infers.
      conditional := scope.AsConditionalTypeNode()
      if child == conditional.TrueType && typeInfersName(conditional.ExtendsType, name) {
        return true
      }
    case shimast.KindSourceFile,
      shimast.KindBlock,
      shimast.KindModuleBlock:
      if statementsBindName(scope.Statements(), name) {
        return true
      }
    case shimast.KindCaseBlock:
      if block := scope.AsCaseBlock(); block.Clauses != nil {
        for _, clause := range block.Clauses.Nodes {
          if statementsBindName(clause.Statements(), name) {
            return true
          }
        }
      }
    case shimast.KindClassExpression:
      if identifierText(scope.Name()) == name {
        return true
      }
      parameters = scope.TypeParameterList()
    case shimast.KindClassDeclaration,
      shimast.KindInterfaceDeclaration,
      shimast.KindTypeAliasDeclaration:
      parameters = scope.TypeParameterList()
    case shimast.KindMappedType:
      if parameter := scope.AsMappedTypeNode().TypeParameter; parameter != nil &&
        identifierText(parameter.Name()) == name {
        return true
      }
    default:
      if function := scope.FunctionLikeData(); function != nil {
        parameters = function.TypeParameters
      }
    }
    if parameters != nil {
      for _, parameter := range parameters.Nodes {
        if identifierText(parameter.Name()) == name {
          return true
        }
      }
    }
  }
  return false
}

// typeInfersName reports whether an `extends` type holds `infer name` for its
// own conditional type. The `extends` type of a nested one keeps its names.
func typeInfersName(node *shimast.Node, name string) bool {
  if node.Kind == shimast.KindInferType &&
    identifierText(node.AsInferTypeNode().TypeParameter.Name()) == name {
    return true
  }
  return node.ForEachChild(func(child *shimast.Node) bool {
    if node.Kind == shimast.KindConditionalType && child == node.AsConditionalTypeNode().ExtendsType {
      return false
    }
    return typeInfersName(child, name)
  })
}

// statementsBindName reports whether one of the statements declares `name` in
// their shared scope.
//
// The guard is intentionally comprehensive: it returns true when the
// wrapper name is bound by ANY declaration, because over-bailing
// (declining to rewrite a real global wrapper because a same-named binding
// exists) suppresses this rule's finding as well as its fix. A same-named
// value binding need not create a type, and an import's type meaning is not
// resolved here. The conservative guard recognizes bindings from:
//   - a `type` / `interface` / `class` / `enum` declaration,
//   - a `function` declaration,
//   - a `namespace` / `module` declaration,
//   - a `let` / `const` / `var` value declaration,
//   - an import binding (default, namespace, or named — including an
//     aliased `{ X as String }`, where the LOCAL name is what binds), or
//   - an `import X = require(...)` / `import X = A.B` binding.
func statementsBindName(statements []*shimast.Node, name string) bool {
  for _, stmt := range statements {
    if stmt == nil {
      continue
    }
    switch stmt.Kind {
    case shimast.KindTypeAliasDeclaration:
      if alias := stmt.AsTypeAliasDeclaration(); alias != nil &&
        identifierText(alias.Name()) == name {
        return true
      }
    case shimast.KindInterfaceDeclaration:
      if iface := stmt.AsInterfaceDeclaration(); iface != nil &&
        identifierText(iface.Name()) == name {
        return true
      }
    case shimast.KindClassDeclaration:
      if cls := stmt.AsClassDeclaration(); cls != nil &&
        identifierText(cls.Name()) == name {
        return true
      }
    case shimast.KindEnumDeclaration:
      if enm := stmt.AsEnumDeclaration(); enm != nil &&
        identifierText(enm.Name()) == name {
        return true
      }
    case shimast.KindFunctionDeclaration:
      if fn := stmt.AsFunctionDeclaration(); fn != nil &&
        identifierText(fn.Name()) == name {
        return true
      }
    case shimast.KindModuleDeclaration:
      if mod := stmt.AsModuleDeclaration(); mod != nil &&
        identifierText(mod.Name()) == name {
        return true
      }
    case shimast.KindVariableStatement:
      if variableStatementBindsName(stmt, name) {
        return true
      }
    case shimast.KindImportDeclaration:
      if importDeclarationBindsName(stmt, name) {
        return true
      }
    case shimast.KindImportEqualsDeclaration:
      if imp := stmt.AsImportEqualsDeclaration(); imp != nil &&
        identifierText(imp.Name()) == name {
        return true
      }
    }
  }
  return false
}

// variableStatementBindsName reports whether a top-level `let`/`const`/`var`
// statement binds `name` through a (possibly destructured) declaration.
func variableStatementBindsName(stmt *shimast.Node, name string) bool {
  vs := stmt.AsVariableStatement()
  if vs == nil || vs.DeclarationList == nil {
    return false
  }
  list := vs.DeclarationList.AsVariableDeclarationList()
  if list == nil || list.Declarations == nil {
    return false
  }
  for _, declNode := range list.Declarations.Nodes {
    if declNode == nil {
      continue
    }
    decl := declNode.AsVariableDeclaration()
    if decl != nil && bindingNameContains(decl.Name(), name) {
      return true
    }
  }
  return false
}

// bindingNameContains reports whether a binding name (a plain identifier or
// an object/array binding pattern) introduces `name`.
func bindingNameContains(binding *shimast.Node, name string) bool {
  if binding == nil {
    return false
  }
  if binding.Kind == shimast.KindIdentifier {
    return identifierText(binding) == name
  }
  found := false
  binding.ForEachChild(func(child *shimast.Node) bool {
    if child == nil {
      return false
    }
    if child.Kind == shimast.KindBindingElement {
      if elem := child.AsBindingElement(); elem != nil &&
        bindingNameContains(elem.Name(), name) {
        found = true
        return true
      }
    }
    return false
  })
  return found
}

// importDeclarationBindsName reports whether a top-level import statement
// introduces `name` as a local binding: a default import, a namespace
// import, or a named import (using the LOCAL name, so `{ X as String }`
// binds `String`).
func importDeclarationBindsName(stmt *shimast.Node, name string) bool {
  decl := stmt.AsImportDeclaration()
  if decl == nil || decl.ImportClause == nil {
    return false
  }
  clause := decl.ImportClause.AsImportClause()
  if clause == nil {
    return false
  }
  if identifierText(clause.Name()) == name {
    return true
  }
  bindings := clause.NamedBindings
  if bindings == nil {
    return false
  }
  switch bindings.Kind {
  case shimast.KindNamespaceImport:
    if ns := bindings.AsNamespaceImport(); ns != nil &&
      identifierText(ns.Name()) == name {
      return true
    }
  case shimast.KindNamedImports:
    named := bindings.AsNamedImports()
    if named == nil || named.Elements == nil {
      return false
    }
    for _, specNode := range named.Elements.Nodes {
      if specNode == nil {
        continue
      }
      if spec := specNode.AsImportSpecifier(); spec != nil &&
        identifierText(spec.Name()) == name {
        return true
      }
    }
  }
  return false
}

// wrapperPrimitive maps a boxed object type name (e.g. "String") to its
// primitive keyword equivalent (e.g. "string"). Returns ("", false) for
// names that are not recognized wrapper types.
func wrapperPrimitive(name string) (string, bool) {
  switch name {
  case "String":
    return "string", true
  case "Number":
    return "number", true
  case "Boolean":
    return "boolean", true
  case "Symbol":
    return "symbol", true
  case "BigInt":
    return "bigint", true
  case "Object":
    return "object", true
  }
  return "", false
}

// preferLiteralEnumMember: computed enum members are harder to inspect.
// typescript-eslint strict: https://typescript-eslint.io/rules/prefer-literal-enum-member/
type preferLiteralEnumMember struct{}

func (preferLiteralEnumMember) Name() string           { return "typescript/prefer-literal-enum-member" }
func (preferLiteralEnumMember) Visits() []shimast.Kind { return []shimast.Kind{shimast.KindEnumMember} }
func (preferLiteralEnumMember) Check(ctx *Context, node *shimast.Node) {
  member := node.AsEnumMember()
  if member == nil || member.Initializer == nil || isLiteralLike(member.Initializer) {
    return
  }
  ctx.Report(member.Initializer, "Enum member initializer should be a literal value.")
}

// consistentTypeAssertions: prefer `value as Type` over `<Type>value`.
// typescript-eslint stylistic: https://typescript-eslint.io/rules/consistent-type-assertions/
type consistentTypeAssertions struct{}

func (consistentTypeAssertions) Name() string { return "typescript/consistent-type-assertions" }
func (consistentTypeAssertions) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindTypeAssertionExpression}
}
func (consistentTypeAssertions) Check(ctx *Context, node *shimast.Node) {
  ctx.Report(node, "Use `as` type assertions instead of angle-bracket assertions.")
}

// consistentTypeDefinitions: prefer interfaces for object-shaped public
// contracts. This mirrors typescript-eslint's default option.
// typescript-eslint stylistic: https://typescript-eslint.io/rules/consistent-type-definitions/
type consistentTypeDefinitions struct{}

func (consistentTypeDefinitions) Name() string { return "typescript/consistent-type-definitions" }
func (consistentTypeDefinitions) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindTypeAliasDeclaration}
}
func (consistentTypeDefinitions) Check(ctx *Context, node *shimast.Node) {
  alias := node.AsTypeAliasDeclaration()
  if alias == nil || alias.Type == nil || preferAsConstUnwrapType(alias.Type).Kind != shimast.KindTypeLiteral {
    return
  }
  ctx.Report(node, "Use an interface instead of a type literal alias.")
}

// dotNotation: `obj["prop"]` should be `obj.prop` when the key is a valid
// identifier and the types let a dot read it.
// ESLint canonical: https://eslint.org/docs/latest/rules/dot-notation
type dotNotation struct{}

// NeedsTypeChecker declares the rule type-aware: brackets reach a private member
// and an index signature where a dot does not compile (#2966).
func (dotNotation) NeedsTypeChecker() bool { return true }

func (dotNotation) Name() string { return "dot-notation" }
func (dotNotation) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindElementAccessExpression}
}
func (dotNotation) Check(ctx *Context, node *shimast.Node) {
  access := node.AsElementAccessExpression()
  if access == nil || access.Expression == nil || access.ArgumentExpression == nil {
    return
  }
  key := stringLiteralText(access.ArgumentExpression)
  // The types come last, so a file without such a key asks for none.
  if key == "" || !isSimpleIdentifierName(key) || !dotReadsKey(ctx, node, key) {
    return
  }
  message := "Use dot notation instead of a string literal property access."
  src := ctx.File.Text()
  // Determine where the bracket access begins. With an optional chain
  // (`obj?.["foo"]`) the `?.` token already separates object from access, so
  // we replace the `["foo"]` tail with `foo`. Otherwise we replace the
  // `["foo"]` tail with `.foo`.
  var replaceFrom int
  var replacement string
  if access.QuestionDotToken != nil {
    replaceFrom = shimscanner.SkipTrivia(src, access.QuestionDotToken.End())
    replacement = key
  } else {
    replaceFrom = access.Expression.End()
    replacement = "." + key
    // A bare decimal-integer receiver lexes an immediately following `.` as
    // the number's own decimal point, so `5["toString"]` → `5.toString` is a
    // syntax error (TS1351). Emit a separating space (`5 .toString`) exactly
    // where ESLint's dot-notation does. Parenthesized `(5)`, hex/octal/binary,
    // float, exponent, and bigint receivers all take `.` as member access
    // cleanly, so they keep the dot tight.
    if access.Expression.Kind == shimast.KindNumericLiteral &&
      isDecimalIntegerLiteralText(nodeText(ctx.File, access.Expression)) {
      replacement = " " + replacement
    }
  }
  if replaceFrom < 0 || replaceFrom >= node.End() {
    ctx.Report(node, message)
    return
  }
  edit := TextEdit{Pos: replaceFrom, End: node.End(), Text: spliceText(src, replaceFrom, node.End(), replacement)}
  switch {
  // A comment inside the replaced `[…]` tail (`p1 /* keep */ ["foo"]`) would be
  // silently deleted by the splice, so it is never imposed — matching ESLint
  // dot-notation's `commentsExistBetween` guard. The rewrite itself is still
  // correct, so it is offered as an opt-in suggestion that names the loss.
  case hasCommentBetween(src, replaceFrom, node.End()):
    ctx.ReportSuggestion(
      node,
      message,
      "Use dot notation, discarding the comment inside the brackets.",
      edit,
    )
  // Conservative: keep reserved words as bracket access. Modern JS accepts
  // `obj.class`/`obj.if`/etc. syntactically but mixing them with member
  // expression syntax is jarring and can confuse minifiers and older runtimes.
  // ESLint's default `allowKeywords: true` does rewrite them, so the edit is
  // offered as an opt-in suggestion rather than withheld outright.
  case isReservedWord(key):
    ctx.ReportSuggestion(
      node,
      message,
      "Use dot notation for the reserved word `"+key+"`.",
      edit,
    )
  default:
    ctx.ReportFix(node, message, edit)
  }
}

// dotReadsKey reports whether the compiler accepts key behind a dot where the
// element access node has it in brackets. Without a checker nothing speaks
// against it.
//
// Unlike ESLint, which knows no types, and typescript-eslint, whose default
// options ask for a dot that does not compile, the rule stays silent there.
func dotReadsKey(ctx *Context, node *shimast.Node, key string) bool {
  if ctx.Checker == nil {
    return true
  }
  access := node.AsElementAccessExpression()
  object := ctx.Checker.GetApparentType(ctx.Checker.GetNonNullableType(ctx.Checker.GetTypeAtLocation(access.Expression)))
  if object == nil || object.Flags()&shimchecker.TypeFlagsAny != 0 {
    return true
  }
  // A union has the property when each part has it or an index signature for it.
  if property := ctx.Checker.GetPropertyOfType(object, key); property != nil {
    if !ctx.Checker.IsValidPropertyAccessForCompletions(node, object, property) {
      return false
    }
    // That answer is about reading. A setter can be private beside a getter
    // that is not.
    return !isWrittenReference(node) || !slices.ContainsFunc(shimast.SymbolDeclarationsOf(property), func(declaration *shimast.Node) bool {
      return declaration.Kind == shimast.KindSetAccessor &&
        declaration.ModifierFlags()&(shimast.ModifierFlagsPrivate|shimast.ModifierFlagsProtected) != 0
    })
  }
  name := ctx.Checker.GetTypeAtLocation(access.ArgumentExpression)
  for _, index := range ctx.Checker.GetIndexInfosOfType(object) {
    if ctx.Checker.IsTypeAssignableTo(name, index.KeyType()) {
      return !ctx.compiler.noPropertyAccessFromIndexSignature()
    }
  }
  // The type has no such key, which only the dot always calls an error. The
  // compiler lets JavaScript add one later.
  return node.Flags&shimast.NodeFlagsJavaScriptFile != 0
}

// isDecimalIntegerLiteralText reports whether raw is a numeric literal written
// as a plain decimal integer — ASCII digits with optional `_` separators and
// no radix prefix, decimal point, exponent, or bigint `n` suffix. A `.`
// spliced directly after such a receiver is lexed as the number's own decimal
// point (`5["x"]` → `5.x` is a SyntaxError), so dot-notation inserts a
// separating space. Mirrors ESLint astUtils.isDecimalInteger.
func isDecimalIntegerLiteralText(raw string) bool {
  if raw == "" {
    return false
  }
  for i := 0; i < len(raw); i++ {
    if c := raw[i]; (c < '0' || c > '9') && c != '_' {
      return false
    }
  }
  return true
}

// isReservedWord reports whether `value` is an ECMAScript reserved word. The
// `dot-notation` autofix uses this to skip the rewrite even though modern
// parsers accept reserved-word member names: leaving bracket access matches
// the conservative branch ESLint takes when `allowKeywords: false`.
func isReservedWord(value string) bool {
  switch value {
  case "break", "case", "catch", "class", "const", "continue",
    "debugger", "default", "delete", "do", "else", "enum",
    "export", "extends", "false", "finally", "for", "function",
    "if", "implements", "import", "in", "instanceof", "interface",
    "let", "new", "null", "package", "private", "protected",
    "public", "return", "static", "super", "switch", "this",
    "throw", "true", "try", "typeof", "var", "void",
    "while", "with", "yield", "await":
    return true
  }
  return false
}

// isSimpleIdentifierName reports whether value is a valid bare identifier
// (ASCII letters, digits, underscore, dollar sign; digits not first). Used
// by dotNotation to decide whether bracket access can become dot access.
func isSimpleIdentifierName(value string) bool {
  if value == "" {
    return false
  }
  for i, r := range value {
    if r == '_' || r == '$' || r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' {
      continue
    }
    if i > 0 && r >= '0' && r <= '9' {
      continue
    }
    return false
  }
  return true
}

// noUnsafeDeclarationMerging: class/interface merging hides runtime vs type
// surface differences.
// typescript-eslint recommended: https://typescript-eslint.io/rules/no-unsafe-declaration-merging/
type noUnsafeDeclarationMerging struct{}

func (noUnsafeDeclarationMerging) Name() string { return "typescript/no-unsafe-declaration-merging" }
func (noUnsafeDeclarationMerging) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (noUnsafeDeclarationMerging) Check(ctx *Context, node *shimast.Node) {
  // Declarations merge only inside one block, so the block is part of the key.
  type binding struct {
    scope *shimast.Node
    name  string
  }
  classes := map[binding]bool{}
  forEachFileNode(ctx, shimast.KindClassDeclaration, func(child *shimast.Node) {
    if name := identifierText(child.Name()); name != "" {
      classes[binding{child.Parent, name}] = true
    }
  })
  if len(classes) == 0 {
    return
  }
  forEachFileNode(ctx, shimast.KindInterfaceDeclaration, func(ifaceNode *shimast.Node) {
    name := identifierText(ifaceNode.Name())
    if classes[binding{ifaceNode.Parent, name}] {
      ctx.Report(ifaceNode, "Unsafe declaration merging between class and interface '"+name+"'.")
    }
  })
}

func init() {
  Register(noEmptyStaticBlock{})
  Register(noSetterReturn{})
  Register(noUnusedLabels{})
  Register(noDynamicDelete{})
  Register(noNonNullAssertedNullishCoalescing{})
  Register(noUnnecessaryTypeConstraint{})
  Register(noUnsafeDeclarationMerging{})
  Register(noUnsafeFunctionType{})
  Register(noWrapperObjectTypes{})
  Register(preferLiteralEnumMember{})
  Register(consistentTypeAssertions{})
  Register(consistentTypeDefinitions{})
  Register(dotNotation{})
}
