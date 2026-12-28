package linthost

import (
  "slices"
  "strings"
  "sync/atomic"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

const securityRulePrefix = "security/"

// securityFactsKey keeps the securityFacts of a file in its memo.
type securityFactsKey struct{}

// securityFacts is what the security rules learned about the bindings of a
// file. Each binding is judged once, however many calls read it.
type securityFacts struct {
  static  map[*shadowBinding]bool
  modules map[*shadowBinding]*securityModulePath
  written map[*shadowBinding]bool
}

// securityModulePath names a member of a module: `promises.readFile` of `fs`.
// An empty path is the module itself.
type securityModulePath struct {
  module string
  path   []string
}

// securityWrittenCollectCount counts the searches for the written bindings of a
// file. A test requires one for each file.
var securityWrittenCollectCount atomic.Int64

func securityFactsOf(ctx *Context) *securityFacts {
  if cached, ok := ctx.fileValue(securityFactsKey{}); ok {
    return cached.(*securityFacts)
  }
  facts := &securityFacts{
    static:  map[*shadowBinding]bool{},
    modules: map[*shadowBinding]*securityModulePath{},
  }
  ctx.setFileValue(securityFactsKey{}, facts)
  return facts
}

// writes reports whether the file gives binding another value after its
// declaration.
func (facts *securityFacts) writes(ctx *Context, binding *shadowBinding) bool {
  if facts.written == nil {
    facts.written = securityWrittenBindings(ctx)
  }
  return facts.written[binding]
}

type securityDetectBidiCharacters struct{}

func (securityDetectBidiCharacters) Name() string {
  return securityRulePrefix + "detect-bidi-characters"
}
func (securityDetectBidiCharacters) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (securityDetectBidiCharacters) Check(ctx *Context, node *shimast.Node) {
  if ctx.File == nil {
    return
  }
  for pos, r := range ctx.File.Text() {
    if isBidiControlRune(r) {
      ctx.ReportRange(pos, pos+utf8.RuneLen(r), "Detected potential trojan source bidi control character.")
    }
  }
}

type securityDetectBufferNoassert struct{}

func (securityDetectBufferNoassert) Name() string {
  return securityRulePrefix + "detect-buffer-noassert"
}
func (securityDetectBufferNoassert) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (securityDetectBufferNoassert) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Arguments == nil {
    return
  }
  _, method, ok := propertyAccessParts(call.Expression)
  if !ok {
    return
  }
  idx, ok := bufferNoAssertIndex(method)
  if !ok || len(call.Arguments.Nodes) <= idx || !isTrueLiteral(call.Arguments.Nodes[idx]) {
    return
  }
  ctx.Report(node, "Buffer method called with noAssert set to true.")
}

type securityDetectChildProcess struct{}

func (securityDetectChildProcess) Name() string { return securityRulePrefix + "detect-child-process" }
func (securityDetectChildProcess) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (securityDetectChildProcess) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil {
    return
  }
  if module, ok := requireCallModule(call); ok && isChildProcessModule(module) {
    if !isKeptRequire(node) {
      ctx.Report(node, "Found require(\""+module+"\").")
    }
    return
  }
  if call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return
  }
  member := securityModulePathOf(ctx, call.Expression)
  if member != nil && isChildProcessModule(member.module) && len(member.path) == 1 && member.path[0] == "exec" &&
    !isSecurityStaticExpression(ctx, call.Arguments.Nodes[0]) {
    ctx.Report(node, "Found child_process.exec() with non-literal first argument.")
  }
}

// isKeptRequire reports whether the code names the module it requires or reads
// a member of it, so the calls of that name or member decide.
func isKeptRequire(node *shimast.Node) bool {
  _, parent := outsideWrappers(node)
  if parent == nil {
    return false
  }
  switch parent.Kind {
  case shimast.KindVariableDeclaration, shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression:
    return true
  case shimast.KindBinaryExpression:
    return isAssignmentOperator(parent.AsBinaryExpression().OperatorToken.Kind)
  }
  return false
}

type securityDetectDisableMustacheEscape struct{}

func (securityDetectDisableMustacheEscape) Name() string {
  return securityRulePrefix + "detect-disable-mustache-escape"
}
func (securityDetectDisableMustacheEscape) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}
func (securityDetectDisableMustacheEscape) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil || expr.OperatorToken.Kind != shimast.KindEqualsToken {
    return
  }
  _, prop, ok := propertyAccessParts(expr.Left)
  if ok && prop == "escapeMarkup" && isFalseLiteral(expr.Right) {
    ctx.Report(node, "Markup escaping disabled.")
  }
}

type securityDetectEvalWithExpression struct{}

func (securityDetectEvalWithExpression) Name() string {
  return securityRulePrefix + "detect-eval-with-expression"
}
func (securityDetectEvalWithExpression) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (securityDetectEvalWithExpression) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || !readsBareGlobal(ctx, call.Expression, "eval") || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return
  }
  if !isSecurityStaticExpression(ctx, call.Arguments.Nodes[0]) {
    ctx.Report(node, "eval called with a non-literal expression.")
  }
}

type securityDetectNewBuffer struct{}

func (securityDetectNewBuffer) Name() string { return securityRulePrefix + "detect-new-buffer" }
func (securityDetectNewBuffer) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression}
}
func (securityDetectNewBuffer) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsNewExpression()
  if expr == nil || !readsBuffer(ctx, expr.Expression) || expr.Arguments == nil || len(expr.Arguments.Nodes) == 0 {
    return
  }
  if isSecurityStaticExpression(ctx, expr.Arguments.Nodes[0]) {
    return
  }
  message := "Found new Buffer with a non-literal argument."
  replacements := securityNewBufferReplacements(ctx.File, node, expr)
  if len(replacements) == 0 {
    ctx.Report(node, message)
    return
  }
  ctx.ReportFixSuggestions(node, message, nil, replacements...)
}

// securityNewBufferReplacements offers the three successors `new Buffer` was
// split into, and imposes none of them.
//
// Which one is correct depends on what the argument turns out to be —
// `Buffer.from` for a string, array, or buffer; `Buffer.alloc` for a
// zero-filled size; `Buffer.allocUnsafe` for an uninitialized size — and this
// rule fires precisely when the argument is not a literal, so the source
// cannot say. Picking one automatically can change meaning: `Buffer.allocUnsafe`
// expects a numeric size and throws TypeError for a string, while a numeric
// argument requests uninitialized memory rather than copying input data.
//
// Each edit removes `new` and replaces the callee while leaving the argument
// list untouched. It consumes only whitespace immediately after `new`, so a
// comment between `new` and `Buffer` stays in the source. Returns nil when
// those token ranges cannot be bounded or the callee cannot stand where `new`
// stood, which downgrades the caller to a plain diagnostic.
func securityNewBufferReplacements(
  file *shimast.SourceFile,
  node *shimast.Node,
  expr *shimast.NewExpression,
) []Suggestion {
  pos, _ := tokenRange(file, node)
  calleePos, calleeEnd := tokenRange(file, expr.Expression)
  if pos < 0 || expr.Expression == nil || calleePos < pos+len("new") {
    return nil
  }
  src := file.Text()
  newEnd := pos + len("new")
  if newEnd > len(src) || src[pos:newEnd] != "new" || calleeEnd <= calleePos {
    return nil
  }
  removeEnd := newEnd
  for removeEnd < calleePos &&
    (src[removeEnd] == ' ' || src[removeEnd] == '\t' || src[removeEnd] == '\r' || src[removeEnd] == '\n') {
    removeEnd++
  }
  removal, ok := replaceExpression(src, node, pos, removeEnd, "")
  if !ok {
    return nil
  }
  successors := []string{".from", ".alloc", ".allocUnsafe"}
  suggestions := make([]Suggestion, 0, len(successors))
  for _, method := range successors {
    successor := src[calleePos:calleeEnd] + method
    suggestions = append(suggestions, Suggestion{
      Title: "Replace with `" + successor + "`.",
      Edits: []TextEdit{
        removal,
        {Pos: calleePos, End: calleeEnd, Text: successor},
      },
    })
  }
  return suggestions
}

type securityDetectNoCSRFBeforeMethodOverride struct{}

func (securityDetectNoCSRFBeforeMethodOverride) Name() string {
  return securityRulePrefix + "detect-no-csrf-before-method-override"
}
func (securityDetectNoCSRFBeforeMethodOverride) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (securityDetectNoCSRFBeforeMethodOverride) Check(ctx *Context, _ *shimast.Node) {
  seenCSRF := false
  forEachFileNode(ctx, shimast.KindCallExpression, func(child *shimast.Node) {
    call := child.AsCallExpression()
    object, method, ok := propertyAccessParts(call.Expression)
    if !ok || (method != "csrf" && method != "methodOverride") || !readsExpress(ctx, object) {
      return
    }
    switch method {
    case "csrf":
      seenCSRF = true
    case "methodOverride":
      if seenCSRF {
        ctx.Report(child, "CSRF middleware is configured before methodOverride.")
      }
    }
  })
}

// readsExpress reports whether node reads the module `express`, or an `express`
// that the file does not declare.
func readsExpress(ctx *Context, node *shimast.Node) bool {
  if readsBareGlobal(ctx, unwrapReferenceExpression(node), "express") {
    return true
  }
  member := securityModulePathOf(ctx, node)
  return member != nil && member.module == "express" && len(member.path) == 0
}

type securityDetectNonLiteralFSFilename struct{}

func (securityDetectNonLiteralFSFilename) Name() string {
  return securityRulePrefix + "detect-non-literal-fs-filename"
}
func (securityDetectNonLiteralFSFilename) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (securityDetectNonLiteralFSFilename) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return
  }
  member := securityModulePathOf(ctx, call.Expression)
  if member == nil || !isFSModule(member.module) {
    return
  }
  path := member.path
  if len(path) == 2 && path[0] == "promises" {
    path = path[1:]
  }
  if len(path) != 1 {
    return
  }
  for index, argument := range call.Arguments.Nodes {
    if index == fsFilenameArguments(path[0]) {
      return
    }
    if !isSecurityStaticExpression(ctx, argument) {
      ctx.Report(node, "Found "+path[0]+" from package \""+member.module+"\" with non-literal filename argument.")
      return
    }
  }
}

type securityDetectNonLiteralRegexp struct{}

func (securityDetectNonLiteralRegexp) Name() string {
  return securityRulePrefix + "detect-non-literal-regexp"
}
func (securityDetectNonLiteralRegexp) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindNewExpression, shimast.KindCallExpression}
}
func (securityDetectNonLiteralRegexp) Check(ctx *Context, node *shimast.Node) {
  args := node.Arguments()
  if len(args) == 0 || readsGlobal(ctx, node.Expression(), "RegExp") == "" {
    return
  }
  if !isSecurityStaticExpression(ctx, args[0]) {
    ctx.Report(node, "Found non-literal argument to RegExp constructor.")
  }
}

type securityDetectNonLiteralRequire struct{}

func (securityDetectNonLiteralRequire) Name() string {
  return securityRulePrefix + "detect-non-literal-require"
}
func (securityDetectNonLiteralRequire) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindCallExpression}
}
func (securityDetectNonLiteralRequire) Check(ctx *Context, node *shimast.Node) {
  call := node.AsCallExpression()
  if call == nil || !readsRequire(call.Expression) || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return
  }
  if !isSecurityStaticExpression(ctx, call.Arguments.Nodes[0]) {
    ctx.Report(node, "Found non-literal argument in require.")
  }
}

type securityDetectObjectInjection struct{}

func (securityDetectObjectInjection) Name() string {
  return securityRulePrefix + "detect-object-injection"
}
func (securityDetectObjectInjection) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindElementAccessExpression}
}
func (securityDetectObjectInjection) Check(ctx *Context, node *shimast.Node) {
  access := node.AsElementAccessExpression()
  if access == nil || isStaticPropertyKey(access.ArgumentExpression) {
    return
  }
  ctx.Report(node, "Generic object injection sink.")
}

type securityDetectPossibleTimingAttacks struct{}

func (securityDetectPossibleTimingAttacks) Name() string {
  return securityRulePrefix + "detect-possible-timing-attacks"
}
func (securityDetectPossibleTimingAttacks) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindBinaryExpression}
}
func (securityDetectPossibleTimingAttacks) Check(ctx *Context, node *shimast.Node) {
  expr := node.AsBinaryExpression()
  if expr == nil || expr.OperatorToken == nil || !isEqualityOperator(expr.OperatorToken.Kind) {
    return
  }
  if namesSecret(expr.Left) || namesSecret(expr.Right) {
    ctx.Report(node, "Potential timing attack from direct secret comparison.")
  }
}

type securityDetectPseudoRandomBytes struct{}

func (securityDetectPseudoRandomBytes) Name() string {
  return securityRulePrefix + "detect-pseudoRandomBytes"
}
func (securityDetectPseudoRandomBytes) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindPropertyAccessExpression}
}
func (securityDetectPseudoRandomBytes) Check(ctx *Context, node *shimast.Node) {
  obj, prop, ok := propertyAccessParts(node)
  if !ok || prop != "pseudoRandomBytes" || !readsNodeGlobal(ctx, obj, "crypto", "crypto") {
    return
  }
  message := "Found the deprecated crypto.pseudoRandomBytes name. Use `crypto.randomBytes` instead."
  edits := securityRandomBytesEdits(ctx.File, node)
  if len(edits) == 0 {
    ctx.Report(node, message)
    return
  }
  if member := securityModulePathOf(ctx, obj); member != nil && isNodeCryptoModule(member.module) && len(member.path) == 0 &&
    !securityFactsOf(ctx).writes(ctx, lexicalScopesOf(ctx, obj).bindingOf(obj)) {
    ctx.ReportFix(node, message, edits...)
    return
  }
  ctx.ReportSuggestion(node, message, "Replace with `crypto.randomBytes`.", edits...)
}

// securityRandomBytesEdits renames the member being accessed to `randomBytes`
// and touches nothing else.
//
// The caller imposes the rewrite only when the declaration this reference reads
// is an import or a require of Node's `crypto` module that no later write
// replaces. An undeclared `crypto` can come from another script or runtime, so
// it receives the same edit as an opt-in suggestion instead.
//
// Only the member name is replaced, so `crypto.pseudoRandomBytes` passed
// around as a value — not just called — is repaired the same way. Returns nil
// when the name token cannot be located, which downgrades the caller to a
// plain diagnostic.
func securityRandomBytesEdits(file *shimast.SourceFile, node *shimast.Node) []TextEdit {
  access := node.AsPropertyAccessExpression()
  if access == nil {
    return nil
  }
  pos, end := tokenRange(file, access.Name())
  if pos < 0 {
    return nil
  }
  return []TextEdit{{Pos: pos, End: end, Text: "randomBytes"}}
}

func isNodeCryptoModule(module string) bool {
  return module == "crypto" || module == "node:crypto"
}

type securityDetectUnsafeRegex struct{}

func (securityDetectUnsafeRegex) Name() string { return securityRulePrefix + "detect-unsafe-regex" }
func (securityDetectUnsafeRegex) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindRegularExpressionLiteral, shimast.KindNewExpression, shimast.KindCallExpression}
}
func (securityDetectUnsafeRegex) Check(ctx *Context, node *shimast.Node) {
  pattern, flags := "", ""
  if node.Kind == shimast.KindRegularExpressionLiteral {
    text := nodeText(ctx.File, node)
    end := strings.LastIndex(text, "/")
    if end <= 0 {
      return
    }
    pattern, flags = text[1:end], text[end+1:]
  } else {
    args := node.Arguments()
    if len(args) == 0 || readsGlobal(ctx, node.Expression(), "RegExp") == "" {
      return
    }
    pattern = stringLiteralText(args[0])
  }
  if repeatsRepetition(pattern, strings.Contains(flags, "v")) {
    ctx.Report(node, "Unsafe regular expression.")
  }
}

// securityWrittenBindings returns the bindings the file writes to after their
// declaration, with those that a second `var` declares again.
func securityWrittenBindings(ctx *Context) map[*shadowBinding]bool {
  securityWrittenCollectCount.Add(1)
  written := map[*shadowBinding]bool{}
  forEachFileNodeOf(ctx, writeKinds, func(node *shimast.Node) {
    for _, target := range writeTargetIdentifiers(node) {
      if binding := lexicalScopesOf(ctx, target).bindingOf(target); binding != nil {
        written[binding] = true
      }
    }
  })
  forEachFileNode(ctx, shimast.KindVariableDeclaration, func(node *shimast.Node) {
    for _, name := range bindingIdentifierNodes(node.AsVariableDeclaration().Name()) {
      if binding := lexicalScopesOf(ctx, name).bindingOf(name); binding != nil && binding.name != name {
        written[binding] = true
      }
    }
  })
  return written
}

// securityModulePathOf returns the member of a module that node reads through
// an import, a require, `process.getBuiltinModule`, the variables that hold them
// and their members, or nil.
// It follows the declaration of each name, as eslint-plugin-security does.
func securityModulePathOf(ctx *Context, node *shimast.Node) *securityModulePath {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return nil
  }
  if node.Kind == shimast.KindIdentifier {
    return securityModulePathOfBinding(ctx, lexicalScopesOf(ctx, node).bindingOf(node))
  }
  if module, ok := requireExpressionModule(node); ok {
    return &securityModulePath{module: module}
  }
  if node.Kind == shimast.KindCallExpression {
    if arguments := node.Arguments(); len(arguments) == 1 && unicornReadsGetBuiltinModule(ctx, node) {
      if module := stringLiteralText(arguments[0]); module != "" {
        return &securityModulePath{module: module}
      }
    }
    return nil
  }
  member, ok := referenceMemberParts(node)
  if !ok || member.staticKey == nil || member.private {
    return nil
  }
  return securityModulePathOf(ctx, member.object).member(*member.staticKey)
}

// member returns the path of a member of path. The default export of a CommonJS
// module is the module.
func (path *securityModulePath) member(names ...string) *securityModulePath {
  if path == nil {
    return nil
  }
  next := &securityModulePath{module: path.module, path: slices.Clone(path.path)}
  for _, name := range names {
    if name != "default" {
      next.path = append(next.path, name)
    }
  }
  return next
}

func securityModulePathOfBinding(ctx *Context, binding *shadowBinding) *securityModulePath {
  if binding == nil {
    return nil
  }
  facts := securityFactsOf(ctx)
  if known, ok := facts.modules[binding]; ok {
    return known
  }
  // A declaration that reads itself finds no module.
  facts.modules[binding] = nil
  var found *securityModulePath
  switch declaration := binding.declaration; declaration.Kind {
  case shimast.KindVariableDeclaration:
    if names, ok := destructuredNames(binding.name, declaration); ok {
      found = securityModulePathOf(ctx, declaration.AsVariableDeclaration().Initializer).member(names...)
    }
  case shimast.KindImportClause, shimast.KindNamespaceImport:
    found = importedModulePath(declaration)
  case shimast.KindImportSpecifier:
    imported := declaration.AsImportSpecifier().PropertyName
    if imported == nil {
      imported = declaration.Name()
    }
    found = importedModulePath(declaration).member(shimast.NodeText(imported))
  case shimast.KindImportEqualsDeclaration:
    if reference := declaration.AsImportEqualsDeclaration().ModuleReference; reference != nil &&
      reference.Kind == shimast.KindExternalModuleReference {
      found = &securityModulePath{module: stringLiteralText(reference.AsExternalModuleReference().Expression)}
    }
  }
  facts.modules[binding] = found
  return found
}

// importedModulePath returns the module of the import declaration around node.
func importedModulePath(node *shimast.Node) *securityModulePath {
  for node != nil && node.Kind != shimast.KindImportDeclaration {
    node = node.Parent
  }
  if node == nil {
    return nil
  }
  return &securityModulePath{module: stringLiteralText(node.AsImportDeclaration().ModuleSpecifier)}
}

// destructuredNames returns the property names from the initializer of
// declaration down to name, and false when a pattern hides one.
func destructuredNames(name, declaration *shimast.Node) ([]string, bool) {
  var names []string
  for node := name.Parent; node != declaration; node = node.Parent {
    if node == nil || node.Kind == shimast.KindArrayBindingPattern {
      return nil, false
    }
    if node.Kind != shimast.KindBindingElement {
      continue
    }
    element := node.AsBindingElement()
    if element.DotDotDotToken != nil {
      continue
    }
    key := element.PropertyName
    if key == nil {
      key = element.Name()
    }
    if key.Kind != shimast.KindIdentifier && key.Kind != shimast.KindStringLiteral {
      return nil, false
    }
    names = append(names, shimast.NodeText(key))
  }
  slices.Reverse(names)
  return names, true
}

func propertyAccessParts(node *shimast.Node) (*shimast.Node, string, bool) {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindPropertyAccessExpression {
    return nil, "", false
  }
  access := node.AsPropertyAccessExpression()
  if access == nil {
    return nil, "", false
  }
  prop := identifierText(access.Name())
  return access.Expression, prop, prop != ""
}

func requireCallModule(call *shimast.CallExpression) (string, bool) {
  if call == nil || !readsRequire(call.Expression) || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return "", false
  }
  module := stringLiteralText(call.Arguments.Nodes[0])
  return module, module != ""
}

func requireExpressionModule(node *shimast.Node) (string, bool) {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindCallExpression {
    return "", false
  }
  return requireCallModule(node.AsCallExpression())
}

// isSecurityStaticExpression reports whether the source fixes the value of node:
// a literal, a text or path built from static parts, a place of the module, or
// a variable that keeps such a value.
func isSecurityStaticExpression(ctx *Context, node *shimast.Node) bool {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindStringLiteral,
    shimast.KindNumericLiteral,
    shimast.KindBigIntLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindRegularExpressionLiteral,
    shimast.KindTrueKeyword,
    shimast.KindFalseKeyword,
    shimast.KindNullKeyword:
    return true
  case shimast.KindIdentifier:
    if name := identifierText(node); (name == "__dirname" || name == "__filename") && namesGlobal(ctx, node) {
      return true
    }
    return isSecurityStaticBinding(ctx, lexicalScopesOf(ctx, node).bindingOf(node)) || isPathConstant(ctx, node)
  case shimast.KindTemplateExpression:
    expr := node.AsTemplateExpression()
    if expr == nil || expr.TemplateSpans == nil {
      return false
    }
    for _, spanNode := range expr.TemplateSpans.Nodes {
      span := spanNode.AsTemplateSpan()
      if span == nil || !isSecurityStaticExpression(ctx, span.Expression) {
        return false
      }
    }
    return true
  case shimast.KindBinaryExpression:
    expr := node.AsBinaryExpression()
    if expr == nil || expr.OperatorToken == nil || isAssignmentOperator(expr.OperatorToken.Kind) {
      return false
    }
    switch expr.OperatorToken.Kind {
    case shimast.KindCommaToken, shimast.KindAmpersandAmpersandToken, shimast.KindBarBarToken, shimast.KindQuestionQuestionToken:
      return false
    }
    return isSecurityStaticExpression(ctx, expr.Left) && isSecurityStaticExpression(ctx, expr.Right)
  case shimast.KindCallExpression:
    return isSecurityStaticCall(ctx, node.AsCallExpression())
  case shimast.KindPropertyAccessExpression:
    object, property, _ := propertyAccessParts(node)
    object = stripParens(object)
    if object != nil && object.Kind == shimast.KindMetaProperty {
      return object.AsMetaProperty().KeywordToken == shimast.KindImportKeyword &&
        (property == "url" || property == "dirname" || property == "filename")
    }
    return isPathConstant(ctx, node)
  }
  return false
}

// isSecurityStaticBinding reports whether binding is a variable that keeps a
// static initial value.
func isSecurityStaticBinding(ctx *Context, binding *shadowBinding) bool {
  if binding == nil || binding.declaration.Kind != shimast.KindVariableDeclaration {
    return false
  }
  facts := securityFactsOf(ctx)
  static, known := facts.static[binding]
  if known {
    return static
  }
  // A variable that reads itself has no static value.
  facts.static[binding] = false
  initializer := binding.declaration.AsVariableDeclaration().Initializer
  static = initializer != nil && isSecurityStaticExpression(ctx, initializer) && !facts.writes(ctx, binding)
  facts.static[binding] = static
  return static
}

// isSecurityStaticCall reports whether the call builds a path from static
// parts, or asks for the working directory or the place of a module.
func isSecurityStaticCall(ctx *Context, call *shimast.CallExpression) bool {
  if call == nil || call.Arguments == nil {
    return false
  }
  callee := unwrapReferenceExpression(call.Expression)
  if isMatchingPropertyAccess(callee, "process", "cwd") && namesGlobal(ctx, callee.Expression()) {
    return true
  }
  if !(isMatchingPropertyAccess(callee, "require", "resolve") && namesGlobal(ctx, callee.Expression())) {
    member := securityModulePathOf(ctx, callee)
    if member == nil {
      return false
    }
    switch pathMemberName(member) {
    case "basename", "dirname", "extname", "join", "normalize", "relative", "resolve", "toNamespacedPath":
    default:
      if (member.module != "url" && member.module != "node:url") ||
        len(member.path) != 1 || member.path[0] != "fileURLToPath" {
        return false
      }
    }
  }
  for _, argument := range call.Arguments.Nodes {
    if !isSecurityStaticExpression(ctx, argument) {
      return false
    }
  }
  return len(call.Arguments.Nodes) != 0
}

// isPathConstant reports whether node reads the separator or the delimiter of
// the `path` module.
func isPathConstant(ctx *Context, node *shimast.Node) bool {
  name := pathMemberName(securityModulePathOf(ctx, node))
  return name == "sep" || name == "delimiter"
}

// pathMemberName returns the member of the `path` module that member names,
// also through `posix`, or "".
func pathMemberName(member *securityModulePath) string {
  if member == nil {
    return ""
  }
  switch member.module {
  case "path", "node:path", "path/posix", "node:path/posix":
  default:
    return ""
  }
  path := member.path
  if len(path) == 2 && path[0] == "posix" {
    path = path[1:]
  }
  if len(path) != 1 {
    return ""
  }
  return path[0]
}

func bufferNoAssertIndex(method string) (int, bool) {
  if strings.HasPrefix(method, "read") {
    switch method {
    case "readUInt8", "readUInt16LE", "readUInt16BE", "readUInt32LE", "readUInt32BE",
      "readInt8", "readInt16LE", "readInt16BE", "readInt32LE", "readInt32BE",
      "readFloatLE", "readFloatBE", "readDoubleLE", "readDoubleBE":
      return 1, true
    }
  }
  if strings.HasPrefix(method, "write") {
    switch method {
    case "writeUInt8", "writeUInt16LE", "writeUInt16BE", "writeUInt32LE", "writeUInt32BE",
      "writeInt8", "writeInt16LE", "writeInt16BE", "writeInt32LE", "writeInt32BE",
      "writeFloatLE", "writeFloatBE", "writeDoubleLE", "writeDoubleBE":
      return 2, true
    }
  }
  return 0, false
}

// fsFilenameArguments returns how many leading arguments of a method of `fs`
// name a file.
func fsFilenameArguments(method string) int {
  switch strings.TrimSuffix(method, "Sync") {
  case "copyFile", "link", "rename", "symlink":
    return 2
  case "access", "appendFile", "chmod", "chown", "createReadStream", "createWriteStream",
    "exists", "lchmod", "lchown", "lstat", "mkdir", "mkdtemp", "open", "opendir",
    "readFile", "readdir", "readlink", "realpath", "rm", "rmdir", "stat", "truncate",
    "unlink", "unwatchFile", "utimes", "watch", "watchFile", "writeFile":
    return 1
  }
  return 0
}

func isFSModule(module string) bool {
  return module == "fs" || module == "node:fs" || module == "fs/promises" ||
    module == "node:fs/promises" || module == "fs-extra"
}

func isChildProcessModule(module string) bool {
  return module == "child_process" || module == "node:child_process"
}

func isTrueLiteral(node *shimast.Node) bool {
  value, ok := isLiteralBoolean(stripParens(node))
  return ok && value
}

func isFalseLiteral(node *shimast.Node) bool {
  value, ok := isLiteralBoolean(stripParens(node))
  return ok && !value
}

// namesSecret reports whether node is a variable with one of the names of a
// secret. A longer name such as `tokenCount` tells of something else.
func namesSecret(node *shimast.Node) bool {
  switch strings.ToLower(identifierText(unwrapReferenceExpression(node))) {
  case "password", "passwd", "secret", "api", "apikey", "api_key", "token", "auth", "pass", "hash":
    return true
  }
  return false
}

func isBidiControlRune(r rune) bool {
  switch r {
  case '\u061C', '\u200E', '\u200F', '\u202A', '\u202B', '\u202C', '\u202D', '\u202E', '\u2066', '\u2067', '\u2068', '\u2069':
    return true
  }
  return false
}

// repeatsRepetition reports whether pattern repeats without bound a group that
// repeats a part of it without bound, so one text matches in exponentially many
// ways. nested tells that a class can hold another, as under the `v` flag.
//
// The `safe-regex` package that eslint-plugin-security asks also counts `?` and
// bounded ranges. That reports `/^\d+(\.\d+)?$/`, which takes linear time.
func repeatsRepetition(pattern string, nested bool) bool {
  // open holds, for the pattern and each group around index, whether a part of
  // it repeats. closed tells whether a group that repeats a part just ended.
  open, closed := []bool{false}, false
  for index := 0; index < len(pattern); index++ {
    after := false
    switch char := pattern[index]; char {
    case '\\':
      index++
    case '[':
      for depth := 1; depth != 0 && index+1 < len(pattern); {
        index++
        switch pattern[index] {
        case '\\':
          index++
        case '[':
          if nested {
            depth++
          }
        case ']':
          depth--
        }
      }
    case '(':
      open = append(open, false)
    case ')':
      if last := len(open) - 1; last != 0 {
        after = open[last]
        open = open[:last]
        open[last-1] = open[last-1] || after
      }
    case '+', '*', '{':
      if char == '{' && !isOpenRange(pattern[index:]) {
        break
      }
      if closed {
        return true
      }
      open[len(open)-1] = true
    }
    closed = after
  }
  return false
}

// isOpenRange reports whether text starts with a quantifier such as `{2,}`.
func isOpenRange(text string) bool {
  digits := strings.TrimLeft(text[1:], "0123456789")
  return len(digits) < len(text)-1 && strings.HasPrefix(digits, ",}")
}

func init() {
  Register(securityDetectBidiCharacters{})
  Register(securityDetectBufferNoassert{})
  Register(securityDetectChildProcess{})
  Register(securityDetectDisableMustacheEscape{})
  Register(securityDetectEvalWithExpression{})
  Register(securityDetectNewBuffer{})
  Register(securityDetectNoCSRFBeforeMethodOverride{})
  Register(securityDetectNonLiteralFSFilename{})
  Register(securityDetectNonLiteralRegexp{})
  Register(securityDetectNonLiteralRequire{})
  Register(securityDetectObjectInjection{})
  Register(securityDetectPossibleTimingAttacks{})
  Register(securityDetectPseudoRandomBytes{})
  Register(securityDetectUnsafeRegex{})
}
