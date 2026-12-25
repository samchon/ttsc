// unicorn/consistent-destructuring: once a property has been destructured
// from an object with `const {a} = foo`, later reads of `foo.a` in the same
// or a nested scope must use the destructured binding instead.
//
// The port mirrors the current upstream implementation: only `const`
// declarations whose initializer is a bare identifier or `this` are tracked;
// member reads are matched to the most recent preceding declaration through
// checker binding identity so shadowed roots, shadowed bindings, and
// same-name-different-variable pairs never collude. Reads are exempt when
// the root variable or the same member was written between the declaration
// and the read (conservatively including writes from other function scopes,
// which may execute in between through calls or closures), when the read
// sits in a positive `'prop' in obj` guarded branch (TypeScript narrowing),
// or when the member expression is itself written, called, tagged, or
// computed. Replacements ship as editor suggestions — never autofixes —
// exactly like upstream's `hasSuggestions` contract; nested member chains
// report without a suggestion.
//
// eslint-scope concepts translate as follows: variable identity is the
// checker symbol at the identifier (export/merge-normalized on both sides of
// every comparison), scope containment is AST ancestry of the declaration's
// nearest scope-creating node, and `variableScope` is the nearest
// function-like boundary (source file, function, accessor, static block,
// class-field initializer, namespace, or enum body).
// https://github.com/sindresorhus/eslint-plugin-unicorn/blob/main/docs/rules/consistent-destructuring.md
package linthost

import (
  "fmt"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

const unicornConsistentDestructuringMessage = "Use destructured variables over properties."

type unicornConsistentDestructuring struct{}

func (unicornConsistentDestructuring) Name() string {
  return "unicorn/consistent-destructuring"
}
func (unicornConsistentDestructuring) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

// The checker supplies binding identity: distinguishing a shadowing inner
// `foo` (or a shadowing inner destructured binding) from the declaration's
// root is exactly the resolution eslint-scope performs upstream.
func (unicornConsistentDestructuring) NeedsTypeChecker() bool { return true }

// unicornConsistentDestructuringRoot identifies the object of a member: a
// variable by its name and binding, or the `this` of one boundary.
type unicornConsistentDestructuringRoot struct {
  // name is the cooked identifier name; empty for `this`.
  name string
  // symbol is the checker binding of the identifier; nil for `this` or an
  // unresolvable global.
  symbol *shimast.Symbol
  // thisBoundary is the enclosing `this` boundary; nil for an identifier.
  thisBoundary *shimast.Node
}

// unicornConsistentDestructuringMember identifies one property of a root.
type unicornConsistentDestructuringMember struct {
  root     unicornConsistentDestructuringRoot
  property string
}

// unicornConsistentDestructuringDeclaration is one property that a
// `const {…} = foo` / `const {…} = this` declarator takes.
type unicornConsistentDestructuringDeclaration struct {
  // objectEnd is the initializer's end offset; upstream orders every
  // declaration/read/write comparison against it.
  objectEnd int
  // bindings are the names that the pattern gives the property, mostly one.
  bindings []*shimast.Node
  // scope is the nearest scope-creating ancestor of the declarator; a read
  // matches only when it sits inside this scope.
  scope *shimast.Node
}

// unicornConsistentDestructuringWrite is the place of one recorded write.
type unicornConsistentDestructuringWrite struct {
  start         int
  variableScope *shimast.Node
}

// unicornConsistentDestructuringState is the per-file collection pass state.
// Everything recorded is kept under what a read asks for, so a read looks only
// at the declarations and writes of its own member (#2940).
type unicornConsistentDestructuringState struct {
  ctx *Context
  // declarations go by the property first, because its text rules nearly every
  // read out before the checker is asked for a binding.
  declarations map[string]map[unicornConsistentDestructuringRoot][]*unicornConsistentDestructuringDeclaration
  members      []*shimast.Node
  // memberWrites are the writes through a member expression (`foo.a = 1`,
  // `foo.a++`, `delete foo.a`, destructuring assignment targets,
  // `for (foo.a of …)`).
  memberWrites map[unicornConsistentDestructuringMember][]unicornConsistentDestructuringWrite
  // rootWrites are the writes to an identifier binding (assignment, update,
  // for-in/of target, declarator init).
  rootWrites      map[*shimast.Symbol][]unicornConsistentDestructuringWrite
  memberWriteSeen map[*shimast.Node]struct{}
  rootWriteSeen   map[*shimast.Node]struct{}
}

func (unicornConsistentDestructuring) Check(ctx *Context, root *shimast.Node) {
  if ctx == nil || ctx.File == nil || root == nil {
    return
  }
  state := newUnicornConsistentDestructuringState(ctx)
  for _, member := range state.members {
    state.checkMember(member)
  }
}

// newUnicornConsistentDestructuringState collects the file of ctx.
func newUnicornConsistentDestructuringState(ctx *Context) *unicornConsistentDestructuringState {
  state := &unicornConsistentDestructuringState{
    ctx:             ctx,
    declarations:    make(map[string]map[unicornConsistentDestructuringRoot][]*unicornConsistentDestructuringDeclaration),
    memberWrites:    make(map[unicornConsistentDestructuringMember][]unicornConsistentDestructuringWrite),
    rootWrites:      make(map[*shimast.Symbol][]unicornConsistentDestructuringWrite),
    memberWriteSeen: make(map[*shimast.Node]struct{}),
    rootWriteSeen:   make(map[*shimast.Node]struct{}),
  }
  forEachFileNodeOf(ctx, unicornConsistentDestructuringKinds, state.collect)
  return state
}

// unicornConsistentDestructuringKinds are the kinds collect reads.
var unicornConsistentDestructuringKinds = append([]shimast.Kind{
  shimast.KindVariableDeclaration,
  shimast.KindDeleteExpression,
  shimast.KindPropertyAccessExpression,
}, writeKinds...)

// collect records declarations, member reads, member writes, and root-binding
// writes in one source-order pass, mirroring upstream's listener set.
func (s *unicornConsistentDestructuringState) collect(node *shimast.Node) {
  switch node.Kind {
  case shimast.KindVariableDeclaration:
    s.collectDeclaration(node)
    s.collectDeclaratorRootWrites(node)
  case shimast.KindBinaryExpression:
    expression := node.AsBinaryExpression()
    if expression != nil && expression.OperatorToken != nil &&
      isAssignmentOperator(expression.OperatorToken.Kind) {
      forEachAssignmentTarget(expression.Left, s.addDirectMemberWrite)
      s.collectRootWrites(node)
    }
  case shimast.KindPrefixUnaryExpression:
    expression := node.AsPrefixUnaryExpression()
    if expression != nil &&
      (expression.Operator == shimast.KindPlusPlusToken || expression.Operator == shimast.KindMinusMinusToken) {
      s.addDirectMemberWrite(unwrapReferenceExpression(expression.Operand))
      s.collectRootWrites(node)
    }
  case shimast.KindPostfixUnaryExpression:
    expression := node.AsPostfixUnaryExpression()
    if expression != nil &&
      (expression.Operator == shimast.KindPlusPlusToken || expression.Operator == shimast.KindMinusMinusToken) {
      s.addDirectMemberWrite(unwrapReferenceExpression(expression.Operand))
      s.collectRootWrites(node)
    }
  case shimast.KindDeleteExpression:
    expression := node.AsDeleteExpression()
    if expression != nil {
      s.addDirectMemberWrite(unwrapReferenceExpression(expression.Expression))
    }
  case shimast.KindForInStatement, shimast.KindForOfStatement:
    statement := node.AsForInOrOfStatement()
    if statement == nil || statement.Initializer == nil {
      return
    }
    if statement.Initializer.Kind == shimast.KindVariableDeclarationList {
      s.collectForHeadDeclarationRootWrites(statement.Initializer)
      return
    }
    forEachAssignmentTarget(statement.Initializer, s.addDirectMemberWrite)
    s.collectRootWrites(node)
  case shimast.KindPropertyAccessExpression:
    if !unicornConsistentDestructuringIsJsxTagName(node) {
      s.members = append(s.members, node)
    }
  }
}

// collectDeclaration tracks `const {…} = <identifier|this>` declarators.
// Upstream requires the `const` kind, an object pattern, and a "simple"
// initializer (identifier or `this`); parentheses are unwrapped because the
// ESTree oracle never materializes them, while TypeScript assertion wrappers
// intentionally disqualify the initializer exactly as upstream does.
func (s *unicornConsistentDestructuringState) collectDeclaration(node *shimast.Node) {
  declaration := node.AsVariableDeclaration()
  if declaration == nil || declaration.Initializer == nil {
    return
  }
  name := declaration.Name()
  if name == nil || name.Kind != shimast.KindObjectBindingPattern {
    return
  }
  if node.Parent == nil || node.Parent.Kind != shimast.KindVariableDeclarationList ||
    !shimast.IsConst(node) {
    return
  }
  root, ok := s.rootOf(stripParens(declaration.Initializer))
  if !ok {
    return
  }
  scope, taken := unicornConsistentDestructuringNearestScope(node), map[string]*unicornConsistentDestructuringDeclaration{}
  for _, element := range name.Elements() {
    binding := element.AsBindingElement()
    // A read only follows a non-rest element with a plain identifier key, a
    // plain identifier value, and no default.
    if binding.DotDotDotToken != nil || binding.Initializer != nil ||
      binding.Name() == nil || binding.Name().Kind != shimast.KindIdentifier {
      continue
    }
    key := binding.PropertyName
    if key == nil {
      key = binding.Name()
    }
    property := identifierText(key)
    if property == "" {
      continue
    }
    if earlier := taken[property]; earlier != nil {
      earlier.bindings = append(earlier.bindings, binding.Name())
      continue
    }
    entry := &unicornConsistentDestructuringDeclaration{
      objectEnd: declaration.Initializer.End(),
      bindings:  []*shimast.Node{binding.Name()},
      scope:     scope,
    }
    taken[property] = entry
    if s.declarations[property] == nil {
      s.declarations[property] = make(map[unicornConsistentDestructuringRoot][]*unicornConsistentDestructuringDeclaration)
    }
    s.declarations[property][root] = append(s.declarations[property][root], entry)
  }
}

// rootOf returns the identity of the object that a declaration or a member
// reads, or false when it is neither an identifier nor `this`.
func (s *unicornConsistentDestructuringState) rootOf(object *shimast.Node) (unicornConsistentDestructuringRoot, bool) {
  if object.Kind == shimast.KindThisKeyword {
    return unicornConsistentDestructuringRoot{thisBoundary: unicornConsistentDestructuringThisBoundary(object)}, true
  }
  name := identifierText(object)
  if name == "" {
    return unicornConsistentDestructuringRoot{}, false
  }
  return unicornConsistentDestructuringRoot{name: name, symbol: canonicalValueSymbol(s.ctx, object)}, true
}

// addDirectMemberWrite records one `<identifier|this>.<name>` write target.
// Computed properties and private names are skipped, mirroring upstream's
// identifier-property requirement; the object is unwrapped through parens
// and TypeScript assertion wrappers so `foo!.a = 1` still shields `foo.a`.
func (s *unicornConsistentDestructuringState) addDirectMemberWrite(node *shimast.Node) {
  if node == nil || node.Kind != shimast.KindPropertyAccessExpression {
    return
  }
  access := node.AsPropertyAccessExpression()
  if access == nil {
    return
  }
  name := access.Name()
  if name == nil || name.Kind != shimast.KindIdentifier {
    return
  }
  if _, duplicate := s.memberWriteSeen[node]; duplicate {
    return
  }
  s.memberWriteSeen[node] = struct{}{}
  root, ok := s.rootOf(unwrapReferenceExpression(access.Expression))
  if !ok {
    return
  }
  member := unicornConsistentDestructuringMember{root: root, property: identifierText(name)}
  s.memberWrites[member] = append(s.memberWrites[member], unicornConsistentDestructuringWrite{
    start:         shimscanner.SkipTrivia(s.ctx.File.Text(), node.Pos()),
    variableScope: unicornConsistentDestructuringVariableScope(node),
  })
}

// collectRootWrites records identifier write targets of one assignment,
// update, or for-in/of head — the same references eslint-scope marks
// isWrite() on the root variable.
func (s *unicornConsistentDestructuringState) collectRootWrites(node *shimast.Node) {
  for _, identifier := range writeTargetIdentifiers(node) {
    s.addRootWrite(identifier)
  }
}

// collectDeclaratorRootWrites records the initialized bindings of one
// declarator. eslint-scope counts a declarator's init as a write reference,
// which matters when a `var` redeclaration re-binds the tracked root.
func (s *unicornConsistentDestructuringState) collectDeclaratorRootWrites(node *shimast.Node) {
  declaration := node.AsVariableDeclaration()
  if declaration == nil || declaration.Initializer == nil {
    return
  }
  s.addBindingNameWrites(declaration.Name())
}

// collectForHeadDeclarationRootWrites records `for (const x of …)` style
// heads: the declared names are written on every iteration even though the
// declarator itself has no initializer.
func (s *unicornConsistentDestructuringState) collectForHeadDeclarationRootWrites(list *shimast.Node) {
  declarationList := list.AsVariableDeclarationList()
  if declarationList == nil || declarationList.Declarations == nil {
    return
  }
  for _, declaration := range declarationList.Declarations.Nodes {
    if variable := declaration.AsVariableDeclaration(); variable != nil {
      s.addBindingNameWrites(variable.Name())
    }
  }
}

// addBindingNameWrites walks a binding name (identifier or nested pattern)
// and records each bound identifier as a write.
func (s *unicornConsistentDestructuringState) addBindingNameWrites(name *shimast.Node) {
  if name == nil {
    return
  }
  switch name.Kind {
  case shimast.KindIdentifier:
    s.addRootWrite(name)
  case shimast.KindObjectBindingPattern, shimast.KindArrayBindingPattern:
    pattern := name.AsBindingPattern()
    if pattern == nil || pattern.Elements == nil {
      return
    }
    for _, element := range pattern.Elements.Nodes {
      if binding := element.AsBindingElement(); binding != nil {
        s.addBindingNameWrites(binding.Name())
      }
    }
  }
}

func (s *unicornConsistentDestructuringState) addRootWrite(identifier *shimast.Node) {
  if identifier == nil || identifier.Kind != shimast.KindIdentifier {
    return
  }
  if _, duplicate := s.rootWriteSeen[identifier]; duplicate {
    return
  }
  s.rootWriteSeen[identifier] = struct{}{}
  symbol := canonicalValueSymbol(s.ctx, identifier)
  if symbol == nil {
    return
  }
  s.rootWrites[symbol] = append(s.rootWrites[symbol], unicornConsistentDestructuringWrite{
    start:         shimscanner.SkipTrivia(s.ctx.File.Text(), identifier.Pos()),
    variableScope: unicornConsistentDestructuringVariableScope(identifier),
  })
}

// checkMember mirrors upstream's getProblem for one collected member read.
func (s *unicornConsistentDestructuringState) checkMember(node *shimast.Node) {
  access := node.AsPropertyAccessExpression()
  if access == nil || access.Name() == nil {
    return
  }
  // Upstream matches the destructured key against the raw property text
  // (`sourceCode.getText(node.property)`), while write shielding compares
  // cooked names (`node.property.name`). Keep both projections.
  destructuring := s.declarations[nodeText(s.ctx.File, access.Name())]
  if len(destructuring) == 0 || unicornConsistentDestructuringIgnoresMember(node) {
    return
  }
  root, ok := s.rootOf(unwrapReferenceExpression(access.Expression))
  if !ok {
    return
  }
  matching := destructuring[root]
  if len(matching) == 0 {
    return
  }
  memberStart := shimscanner.SkipTrivia(s.ctx.File.Text(), node.Pos())
  memberVariableScope := unicornConsistentDestructuringVariableScope(node)
  member := unicornConsistentDestructuringMember{root: root, property: identifierText(access.Name())}

  var destructured *shimast.Node
  for index := len(matching) - 1; index >= 0 && destructured == nil; index-- {
    declaration := matching[index]
    if declaration.objectEnd < memberStart &&
      !s.rootVariableReassigned(declaration, root, memberStart, memberVariableScope) &&
      !s.memberExpressionReassigned(declaration, member, memberStart, memberVariableScope) &&
      unicornConsistentDestructuringIsAncestor(declaration.scope, node) {
      destructured = s.availableDestructuredMember(declaration, node)
    }
  }
  if destructured == nil {
    return
  }
  if s.inTypeGuardedBranch(node) {
    return
  }
  if unicornConsistentDestructuringHasMemberParent(node) {
    // Upstream never offers to rewrite a nested member chain.
    s.ctx.Report(node, unicornConsistentDestructuringMessage)
    return
  }
  replacement := identifierText(destructured)
  s.ctx.ReportSuggestion(
    node,
    unicornConsistentDestructuringMessage,
    fmt.Sprintf(
      "Replace `%s` with destructured property `%s`.",
      nodeText(s.ctx.File, node),
      replacement,
    ),
    TextEdit{Pos: memberStart, End: node.End(), Text: replacement},
  )
}

// rootVariableReassigned reports whether the declaration's root binding was
// written after the declaration and before the read — conservatively
// treating writes from other function scopes as always intervening, since a
// call or closure may run them between the two points.
func (s *unicornConsistentDestructuringState) rootVariableReassigned(
  declaration *unicornConsistentDestructuringDeclaration,
  root unicornConsistentDestructuringRoot,
  memberStart int,
  memberVariableScope *shimast.Node,
) bool {
  // No write is recorded for a missing symbol.
  for _, write := range s.rootWrites[root.symbol] {
    if write.start < declaration.objectEnd {
      continue
    }
    if write.variableScope != memberVariableScope {
      return true
    }
    if write.start <= memberStart {
      return true
    }
  }
  return false
}

// memberExpressionReassigned reports whether the same `<root>.<property>`
// member was written between the declaration and the read, with the same
// cross-function-scope conservatism as root reassignment.
func (s *unicornConsistentDestructuringState) memberExpressionReassigned(
  declaration *unicornConsistentDestructuringDeclaration,
  member unicornConsistentDestructuringMember,
  memberStart int,
  memberVariableScope *shimast.Node,
) bool {
  for _, write := range s.memberWrites[member] {
    if write.variableScope != memberVariableScope {
      return true
    }
    if write.start >= declaration.objectEnd && write.start <= memberStart {
      return true
    }
  }
  return false
}

// availableDestructuredMember finds the declaration's binding for the read
// property that is still what the name resolves to at the read site (not
// shadowed in between).
func (s *unicornConsistentDestructuringState) availableDestructuredMember(
  declaration *unicornConsistentDestructuringDeclaration,
  member *shimast.Node,
) *shimast.Node {
  for _, value := range declaration.bindings {
    symbol := canonicalValueSymbol(s.ctx, value)
    if symbol != nil && s.resolveValueSymbol(identifierText(value), member) == symbol {
      return value
    }
  }
  return nil
}

// resolveValueSymbol resolves a name from the member read's lexical position
// — the checker equivalent of upstream's findVariable(memberScope, name) —
// normalized the same way canonicalValueSymbol normalizes declarations.
func (s *unicornConsistentDestructuringState) resolveValueSymbol(
  name string,
  location *shimast.Node,
) *shimast.Symbol {
  if s.ctx == nil || s.ctx.Checker == nil || name == "" || location == nil {
    return nil
  }
  symbol := s.ctx.Checker.ResolveName(name, location, shimast.SymbolFlagsValue, false /*excludeGlobals*/)
  if symbol == nil {
    return nil
  }
  if shimast.SymbolFlagsOf(symbol)&shimast.SymbolFlagsExportValue != 0 && shimast.SymbolExportSymbolOf(symbol) != nil {
    symbol = shimast.SymbolExportSymbolOf(symbol)
  }
  return s.ctx.Checker.GetMergedSymbol(symbol)
}

// unicornConsistentDestructuringIgnoresMember ports upstream's
// shouldIgnoreMemberExpression plus its isLeftHandSide util. Element access
// never reaches here (only property accesses are collected), which subsumes the
// `computed` arm. The place is that of the outermost wrapper: the variable would
// not be the object's property in `(foo.a as any) = 1`, and `foo.a!()` would lose
// its `this`, just as without the parentheses and the type assertions.
func unicornConsistentDestructuringIgnoresMember(node *shimast.Node) bool {
  wrapped, parent := outsideWrappers(node)
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case shimast.KindCallExpression, shimast.KindNewExpression:
    if parent.Expression() == wrapped {
      return true
    }
  case shimast.KindTaggedTemplateExpression:
    return parent.AsTaggedTemplateExpression().Tag == wrapped
  }
  return isWrittenReference(wrapped)
}

// inTypeGuardedBranch ports upstream's isInTypeGuardedBranch: a read inside
// the positive branch of a `'prop' in obj` test narrows the type, so the
// destructured binding is not equivalent. Class member boundaries stop the
// upward walk exactly as upstream's boundary list does.
func (s *unicornConsistentDestructuringState) inTypeGuardedBranch(node *shimast.Node) bool {
  child := node
  for parent := node.Parent; parent != nil; parent = parent.Parent {
    if unicornConsistentDestructuringIsGuardBoundary(parent) {
      return false
    }
    if s.inPositiveGuardBranch(parent, child, node) {
      return true
    }
    child = parent
  }
  return false
}

func (s *unicornConsistentDestructuringState) inPositiveGuardBranch(
  parent *shimast.Node,
  child *shimast.Node,
  member *shimast.Node,
) bool {
  switch parent.Kind {
  case shimast.KindConditionalExpression:
    conditional := parent.AsConditionalExpression()
    return conditional != nil && conditional.WhenTrue == child &&
      s.hasMatchingInExpression(conditional.Condition, member)
  case shimast.KindBinaryExpression:
    binary := parent.AsBinaryExpression()
    return binary != nil && binary.OperatorToken != nil &&
      binary.OperatorToken.Kind == shimast.KindAmpersandAmpersandToken &&
      binary.Right == child &&
      s.hasMatchingInExpression(binary.Left, member)
  case shimast.KindIfStatement:
    ifStatement := parent.AsIfStatement()
    return ifStatement != nil && ifStatement.ThenStatement == child &&
      s.hasMatchingInExpression(ifStatement.Expression, member)
  }
  return false
}

func (s *unicornConsistentDestructuringState) hasMatchingInExpression(
  node *shimast.Node,
  member *shimast.Node,
) bool {
  node = stripParens(node)
  if node == nil {
    return false
  }
  if s.matchesInExpression(node, member) {
    return true
  }
  if node.Kind != shimast.KindBinaryExpression {
    return false
  }
  binary := node.AsBinaryExpression()
  if binary == nil || binary.OperatorToken == nil ||
    binary.OperatorToken.Kind != shimast.KindAmpersandAmpersandToken {
    return false
  }
  return s.hasMatchingInExpression(binary.Left, member) ||
    s.hasMatchingInExpression(binary.Right, member)
}

// matchesInExpression recognizes `'name' in <object>` where name is the read
// property and the right side spells the same source text as the read's
// object (paren-stripped on both sides, since the ESTree oracle has no paren
// nodes).
func (s *unicornConsistentDestructuringState) matchesInExpression(
  node *shimast.Node,
  member *shimast.Node,
) bool {
  if node.Kind != shimast.KindBinaryExpression {
    return false
  }
  binary := node.AsBinaryExpression()
  if binary == nil || binary.OperatorToken == nil ||
    binary.OperatorToken.Kind != shimast.KindInKeyword {
    return false
  }
  left := stripParens(binary.Left)
  if left == nil || left.Kind != shimast.KindStringLiteral {
    return false
  }
  access := member.AsPropertyAccessExpression()
  if access == nil {
    return false
  }
  property := access.Name()
  if property == nil || property.Kind != shimast.KindIdentifier {
    return false
  }
  if stringLiteralText(left) != identifierText(property) {
    return false
  }
  return nodeText(s.ctx.File, stripParens(binary.Right)) ==
    nodeText(s.ctx.File, stripParens(access.Expression))
}

// unicornConsistentDestructuringIsGuardBoundary mirrors upstream's
// isInTypeGuardBoundary set: function declarations, class fields (including
// accessor fields), and class methods. Object-literal methods intentionally
// pass through — ESTree walks their FunctionExpression, which is not a
// boundary.
func unicornConsistentDestructuringIsGuardBoundary(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindFunctionDeclaration, shimast.KindPropertyDeclaration:
    return true
  case shimast.KindMethodDeclaration, shimast.KindGetAccessor,
    shimast.KindSetAccessor, shimast.KindConstructor:
    return node.Parent != nil &&
      (node.Parent.Kind == shimast.KindClassDeclaration ||
        node.Parent.Kind == shimast.KindClassExpression)
  }
  return false
}

// unicornConsistentDestructuringHasMemberParent decides whether the ESTree
// parent of the read would itself be a MemberExpression, in which case
// upstream reports without a suggestion. Parentheses do not exist in ESTree,
// so they are skipped — except that a parenthesized (or computed-argument)
// optional chain is capped by a ChainExpression wrapper upstream and
// therefore does get a suggestion.
func unicornConsistentDestructuringHasMemberParent(node *shimast.Node) bool {
  wrapped := node
  passedParens := false
  for wrapped.Parent != nil && wrapped.Parent.Kind == shimast.KindParenthesizedExpression {
    wrapped = wrapped.Parent
    passedParens = true
  }
  parent := wrapped.Parent
  if parent == nil {
    return false
  }
  objectPosition := false
  switch parent.Kind {
  case shimast.KindPropertyAccessExpression:
    access := parent.AsPropertyAccessExpression()
    if access == nil || access.Expression != wrapped {
      return false
    }
    objectPosition = true
  case shimast.KindElementAccessExpression:
    access := parent.AsElementAccessExpression()
    if access == nil {
      return false
    }
    objectPosition = access.Expression == wrapped
    if !objectPosition && access.ArgumentExpression != wrapped {
      return false
    }
  default:
    return false
  }
  if node.Flags&shimast.NodeFlagsOptionalChain != 0 {
    // A ChainExpression caps the optional chain unless the outer access
    // continues the same chain in object position.
    if passedParens || !objectPosition {
      return false
    }
    return parent.Flags&shimast.NodeFlagsOptionalChain != 0
  }
  return true
}

// unicornConsistentDestructuringIsJsxTagName reports whether the property
// access spells (part of) a JSX element tag name. ESTree types those as
// JSXMemberExpression, which upstream's MemberExpression listener never
// sees.
func unicornConsistentDestructuringIsJsxTagName(node *shimast.Node) bool {
  current := node
  for current.Parent != nil && current.Parent.Kind == shimast.KindPropertyAccessExpression {
    access := current.Parent.AsPropertyAccessExpression()
    if access == nil || access.Expression != current {
      return false
    }
    current = current.Parent
  }
  parent := current.Parent
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case shimast.KindJsxOpeningElement, shimast.KindJsxClosingElement,
    shimast.KindJsxSelfClosingElement:
    return true
  }
  return false
}

// unicornConsistentDestructuringNearestScope returns the nearest
// scope-creating ancestor. A read matches a declaration only when the read
// sits inside this node, which is the AST equivalent of eslint-scope's
// child-scope chain containment.
func unicornConsistentDestructuringNearestScope(node *shimast.Node) *shimast.Node {
  for current := node.Parent; current != nil; current = current.Parent {
    switch current.Kind {
    case shimast.KindSourceFile, shimast.KindBlock, shimast.KindModuleBlock,
      shimast.KindCaseBlock, shimast.KindCatchClause,
      shimast.KindForStatement, shimast.KindForInStatement, shimast.KindForOfStatement,
      shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindArrowFunction,
      shimast.KindMethodDeclaration, shimast.KindGetAccessor, shimast.KindSetAccessor,
      shimast.KindConstructor, shimast.KindClassStaticBlockDeclaration,
      shimast.KindClassDeclaration, shimast.KindClassExpression,
      shimast.KindPropertyDeclaration, shimast.KindEnumDeclaration, shimast.KindModuleDeclaration:
      return current
    }
  }
  return nil
}

// unicornConsistentDestructuringVariableScope returns the nearest
// function-like scope — eslint-scope's variableScope — used by the
// conservative cross-scope write checks.
func unicornConsistentDestructuringVariableScope(node *shimast.Node) *shimast.Node {
  for current := node.Parent; current != nil; current = current.Parent {
    switch current.Kind {
    case shimast.KindSourceFile,
      shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindArrowFunction,
      shimast.KindMethodDeclaration, shimast.KindGetAccessor, shimast.KindSetAccessor,
      shimast.KindConstructor, shimast.KindClassStaticBlockDeclaration,
      shimast.KindPropertyDeclaration, shimast.KindEnumDeclaration, shimast.KindModuleDeclaration:
      return current
    }
  }
  return nil
}

// unicornConsistentDestructuringThisBoundary returns the node that owns the
// `this` binding at `node`. Arrow functions inherit `this` and are
// deliberately absent, matching upstream's boundary list.
func unicornConsistentDestructuringThisBoundary(node *shimast.Node) *shimast.Node {
  for current := node.Parent; current != nil; current = current.Parent {
    switch current.Kind {
    case shimast.KindSourceFile,
      shimast.KindFunctionDeclaration, shimast.KindFunctionExpression,
      shimast.KindMethodDeclaration, shimast.KindGetAccessor, shimast.KindSetAccessor,
      shimast.KindConstructor, shimast.KindPropertyDeclaration,
      shimast.KindClassStaticBlockDeclaration:
      return current
    }
  }
  return nil
}

// unicornConsistentDestructuringIsAncestor reports whether scope is an
// ancestor of node.
func unicornConsistentDestructuringIsAncestor(scope *shimast.Node, node *shimast.Node) bool {
  if scope == nil || node == nil {
    return false
  }
  for current := node.Parent; current != nil; current = current.Parent {
    if current == scope {
      return true
    }
  }
  return false
}

func init() {
  Register(unicornConsistentDestructuring{})
}
