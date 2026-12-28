package linthost

import (
  "encoding/json"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// onlyExportComponents enforces React Fast Refresh's module boundary rule:
// files that export React components should not also export non-components.
// Ported from the only-export-components rule of eslint-plugin-react-refresh
// 0.5.8 (MIT).
// https://github.com/ArnaudBarre/eslint-plugin-react-refresh
//
// Upstream also reports a namespace of types alone. The compiler emits nothing
// for one, so it stands beside a component here.
type onlyExportComponents struct{ optionsRule }

type onlyExportComponentsOptions struct {
  ExtraHOCs           []string `json:"extraHOCs"`
  AllowExportNames    []string `json:"allowExportNames"`
  AllowConstantExport bool     `json:"allowConstantExport"`
  CheckJS             bool     `json:"checkJS"`
}

type reactRefreshScan struct {
  ctx                 *Context
  options             onlyExportComponentsOptions
  allowedExportNames  map[string]bool
  validHOCs           map[string]bool
  requireReactImport  bool
  hasExports          bool
  hasReactExport      bool
  reactIsInScope      bool
  localComponents     []*shimast.Node
  nonComponentExports []*shimast.Node
  reactContextExports []*shimast.Node
}

type reactComponentExpressionResult int

const (
  reactComponentExpressionNo reactComponentExpressionResult = iota
  reactComponentExpressionYes
  reactComponentExpressionNeedName
)

const (
  reactRefreshNamedExportMessage = "Fast refresh only works when a file only exports components. Use a new file to share constants or functions between components."
  reactRefreshAnonymousMessage   = "Fast refresh can't handle anonymous components. Add a name to your export."
  reactRefreshLocalMessage       = "Fast refresh only works when a file only exports components. Move your component(s) to a separate file. If all exports are HOCs, add them to the extraHOCs option."
  reactRefreshNoExportMessage    = "Fast refresh only works when a file has exports. Move your component(s) to a separate file."
  reactRefreshContextMessage     = "Fast refresh only works when a file only exports components. Move your React context(s) to a separate file."
)

func (onlyExportComponents) ValidateOptions(raw json.RawMessage) error {
  return onlyExportComponentsOptionsCache.validate(raw)
}

func (onlyExportComponents) Name() string {
  return "react/only-export-components"
}

func (onlyExportComponents) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

var onlyExportComponentsOptionsCache = newJSONOptionsCache[onlyExportComponentsOptions](nil)

func (onlyExportComponents) Check(ctx *Context, node *shimast.Node) {
  options, err := onlyExportComponentsOptionsCache.getForContext(ctx)
  if err != nil {
    return
  }
  if !shouldScanReactRefreshFile(string(ctx.File.FileName()), options.CheckJS) {
    return
  }

  scan := newReactRefreshScan(ctx, options, reactRefreshRequiresReactImport(string(ctx.File.FileName()), options.CheckJS))
  for _, stmt := range node.Statements() {
    scan.handleStatement(stmt)
  }
  scan.report()
}

func newReactRefreshScan(ctx *Context, options onlyExportComponentsOptions, requireReactImport bool) *reactRefreshScan {
  validHOCs := map[string]bool{
    "memo":       true,
    "forwardRef": true,
    "lazy":       true,
  }
  for _, name := range options.ExtraHOCs {
    if name != "" {
      validHOCs[name] = true
    }
  }
  allowed := map[string]bool{}
  for _, name := range options.AllowExportNames {
    if name != "" {
      allowed[name] = true
    }
  }
  return &reactRefreshScan{
    ctx:                ctx,
    options:            options,
    allowedExportNames: allowed,
    validHOCs:          validHOCs,
    requireReactImport: requireReactImport,
  }
}

func shouldScanReactRefreshFile(fileName string, checkJS bool) bool {
  if strings.Contains(fileName, ".test.") ||
    strings.Contains(fileName, ".spec.") ||
    strings.Contains(fileName, ".cy.") ||
    strings.Contains(fileName, ".stories.") {
    return false
  }
  return strings.HasSuffix(fileName, ".tsx") ||
    strings.HasSuffix(fileName, ".jsx") ||
    (checkJS && strings.HasSuffix(fileName, ".js"))
}

func reactRefreshRequiresReactImport(fileName string, checkJS bool) bool {
  return checkJS && strings.HasSuffix(fileName, ".js")
}

func (s *reactRefreshScan) handleStatement(stmt *shimast.Node) {
  exported := hasModifier(stmt, shimast.KindExportKeyword)
  if exported && hasModifier(stmt, shimast.KindDeclareKeyword) {
    // An ambient declaration exports nothing at run time.
    return
  }
  switch stmt.Kind {
  case shimast.KindImportDeclaration:
    s.reactIsInScope = s.reactIsInScope || stringLiteralText(stmt.ModuleSpecifier()) == "react"

  case shimast.KindExportDeclaration:
    s.handleExportDeclaration(stmt)

  case shimast.KindExportAssignment:
    if assignment := stmt.AsExportAssignment(); !assignment.IsExportEquals {
      s.hasExports = true
      s.handleDefaultExportExpression(assignment.Expression, stmt)
    }

  case shimast.KindVariableStatement:
    if exported {
      s.hasExports = true
    }
    for _, declaration := range variableDeclarations(stmt) {
      if exported {
        s.handleExportVariable(declaration)
      } else if s.isLocalComponent(declaration) {
        s.localComponents = append(s.localComponents, declaration.Name())
      }
    }

  case shimast.KindFunctionDeclaration:
    if stmt.Body() == nil {
      // An overload has no code of its own.
      return
    }
    if exported {
      s.hasExports = true
      s.handleExportFunction(stmt, stmt)
      return
    }
    if isReactRefreshComponentName(identifierText(stmt.Name())) {
      s.localComponents = append(s.localComponents, stmt.Name())
    }

  case shimast.KindClassDeclaration:
    if exported {
      s.hasExports = true
      s.handleExportClass(stmt)
    }

  case shimast.KindEnumDeclaration:
    // An enum is a value at run time, and never a component.
    if exported {
      s.hasExports = true
      s.nonComponentExports = append(s.nonComponentExports, stmt.Name())
    }

  case shimast.KindModuleDeclaration:
    if exported && namespaceHoldsCode(stmt) {
      s.hasExports = true
      s.nonComponentExports = append(s.nonComponentExports, stmt.Name())
    }
  }
}

// namespaceHoldsCode reports whether a namespace is an object at run time. One
// of types and of names for the inside is not, as the compiler's
// GetModuleInstanceState decides.
func namespaceHoldsCode(namespace *shimast.Node) bool {
  block, _ := moduleBlockOf(namespace)
  return block != nil && slices.ContainsFunc(block.Statements.Nodes, func(stmt *shimast.Node) bool {
    switch stmt.Kind {
    case shimast.KindInterfaceDeclaration, shimast.KindTypeAliasDeclaration:
      return false
    case shimast.KindImportEqualsDeclaration:
      return hasModifier(stmt, shimast.KindExportKeyword)
    case shimast.KindModuleDeclaration:
      return namespaceHoldsCode(stmt)
    }
    return true
  })
}

func (s *reactRefreshScan) handleExportDeclaration(node *shimast.Node) {
  decl := node.AsExportDeclaration()
  if decl.IsTypeOnly {
    return
  }
  s.hasExports = true
  if decl.ExportClause == nil {
    s.ctx.Report(node, "This rule can't verify that export * only exports components.")
    return
  }
  if decl.ExportClause.Kind != shimast.KindNamedExports {
    return
  }
  for _, element := range decl.ExportClause.Elements() {
    if !element.IsTypeOnly() {
      s.handleExportSpecifier(element, decl.ModuleSpecifier == nil)
    }
  }
}

// handleExportSpecifier judges one name of an export list. isLocal tells that
// the list has no source, so that the file itself declares the name: a class or
// a variable then goes by what it is, and everything else by its name.
func (s *reactRefreshScan) handleExportSpecifier(specifier *shimast.Node, isLocal bool) {
  exported, local := specifier.Name(), specifier.PropertyName()
  if local == nil {
    local = exported
  }
  if identifierText(exported) == "default" {
    exported = local
  }
  if isLocal {
    if binding := lexicalScopesOf(s.ctx, specifier).bindingOf(local); binding != nil {
      switch binding.declaration.Kind {
      case shimast.KindClassDeclaration:
        s.handleExportClass(binding.declaration)
        return
      case shimast.KindVariableDeclaration:
        s.handleExportIdentifier(exported, binding.declaration.Initializer())
        return
      }
    }
  }
  s.handleExportIdentifier(exported, nil)
}

func (s *reactRefreshScan) handleExportVariable(declaration *shimast.Node) {
  if declaration.Initializer() == nil {
    s.nonComponentExports = append(s.nonComponentExports, declaration.Name())
    return
  }
  s.handleExportIdentifier(declaration.Name(), declaration.Initializer())
}

// isLocalComponent reports whether a variable that is not exported where it
// stands holds a component.
func (s *reactRefreshScan) isLocalComponent(declaration *shimast.Node) bool {
  return declaration.Initializer() != nil &&
    isReactRefreshComponentName(identifierText(declaration.Name())) &&
    s.isExpressionReactComponent(declaration.Initializer()) != reactComponentExpressionNo
}

// handleExportFunction judges the function that exportNode exports.
func (s *reactRefreshScan) handleExportFunction(function, exportNode *shimast.Node) {
  if function.Name() == nil {
    s.ctx.Report(exportNode, reactRefreshAnonymousMessage)
    return
  }
  s.handleExportIdentifier(function.Name(), nil)
}

func (s *reactRefreshScan) handleExportClass(class *shimast.Node) {
  name := class.Name()
  if name == nil {
    s.ctx.Report(class, reactRefreshAnonymousMessage)
    return
  }
  if isReactRefreshComponentName(identifierText(name)) && classExtendsAnother(class) && classHasRenderMethod(class) {
    s.hasReactExport = true
    return
  }
  s.nonComponentExports = append(s.nonComponentExports, name)
}

func (s *reactRefreshScan) handleDefaultExportExpression(expr, exportNode *shimast.Node) {
  expr = reactRefreshValue(expr)
  switch expr.Kind {
  case shimast.KindIdentifier:
    s.handleExportIdentifier(expr, nil)
    return
  case shimast.KindFunctionExpression:
    s.handleExportFunction(expr, exportNode)
    return
  case shimast.KindArrowFunction:
    s.ctx.Report(exportNode, reactRefreshAnonymousMessage)
    return
  case shimast.KindCallExpression:
    switch s.isCallExpressionReactComponent(expr) {
    case reactComponentExpressionYes:
      s.hasReactExport = true
      return
    case reactComponentExpressionNeedName:
      s.ctx.Report(exportNode, reactRefreshAnonymousMessage)
      return
    }
  }
  if s.options.AllowConstantExport && isReactRefreshConstantExpression(expr) {
    return
  }
  s.nonComponentExports = append(s.nonComponentExports, expr)
}

// handleExportIdentifier judges one exported name. Without a known value, which
// init is nil for, the name alone decides.
func (s *reactRefreshScan) handleExportIdentifier(nameNode, init *shimast.Node) {
  name := identifierText(nameNode)
  if name == "" {
    s.nonComponentExports = append(s.nonComponentExports, nameNode)
    return
  }
  if s.allowedExportNames[name] {
    return
  }
  isComponent := isReactRefreshComponentName(name)
  if init != nil {
    init = reactRefreshValue(init)
    if s.options.AllowConstantExport && isReactRefreshConstantExpression(init) {
      return
    }
    if isCreateContextCall(init) {
      s.reactContextExports = append(s.reactContextExports, nameNode)
      return
    }
    isComponent = isComponent && s.isExpressionReactComponent(init) != reactComponentExpressionNo
  }
  if isComponent {
    s.hasReactExport = true
    return
  }
  s.nonComponentExports = append(s.nonComponentExports, nameNode)
}

func (s *reactRefreshScan) report() {
  if s.requireReactImport && !s.reactIsInScope {
    return
  }
  if s.hasExports {
    if s.hasReactExport {
      for _, node := range s.nonComponentExports {
        s.ctx.Report(node, reactRefreshNamedExportMessage)
      }
      for _, node := range s.reactContextExports {
        s.ctx.Report(node, reactRefreshContextMessage)
      }
      return
    }
    for _, node := range s.localComponents {
      s.ctx.Report(node, reactRefreshLocalMessage)
    }
    return
  }
  for _, node := range s.localComponents {
    s.ctx.Report(node, reactRefreshNoExportMessage)
  }
}

func isReactRefreshComponentName(name string) bool {
  if name == "" {
    return false
  }
  first := name[0]
  if first < 'A' || first > 'Z' {
    return false
  }
  for i := 1; i < len(name); i++ {
    ch := name[i]
    if (ch >= 'a' && ch <= 'z') ||
      (ch >= 'A' && ch <= 'Z') ||
      (ch >= '0' && ch <= '9') ||
      ch == '_' {
      continue
    }
    return false
  }
  return true
}

// reactRefreshValue returns the expression below its parentheses and below what
// only the type checker reads, such as `a as B`, `a!` or `a<B>`.
func reactRefreshValue(node *shimast.Node) *shimast.Node {
  node = unwrapReferenceExpression(node)
  for node.Kind == shimast.KindExpressionWithTypeArguments {
    node = unwrapReferenceExpression(node.Expression())
  }
  return node
}

func (s *reactRefreshScan) isExpressionReactComponent(node *shimast.Node) reactComponentExpressionResult {
  node = reactRefreshValue(node)
  switch node.Kind {
  case shimast.KindIdentifier:
    return namedReactComponent(node)
  case shimast.KindPropertyAccessExpression:
    return namedReactComponent(node.Name())
  case shimast.KindArrowFunction, shimast.KindFunctionExpression:
    // React hands a component its props and at most a ref.
    if len(node.Parameters()) > 2 {
      return reactComponentExpressionNo
    }
    return functionReactComponent(node)
  case shimast.KindConditionalExpression:
    expr := node.AsConditionalExpression()
    left := s.isExpressionReactComponent(expr.WhenTrue)
    right := s.isExpressionReactComponent(expr.WhenFalse)
    if left == reactComponentExpressionNo || right == reactComponentExpressionNo {
      return reactComponentExpressionNo
    }
    if left == reactComponentExpressionNeedName || right == reactComponentExpressionNeedName {
      return reactComponentExpressionNeedName
    }
    return reactComponentExpressionYes
  case shimast.KindCallExpression:
    return s.isCallExpressionReactComponent(node)
  case shimast.KindTaggedTemplateExpression:
    if s.validHOCs[s.hocName(node)] {
      return reactComponentExpressionNeedName
    }
  }
  return reactComponentExpressionNo
}

// namedReactComponent judges a value by the name it is read under.
func namedReactComponent(name *shimast.Node) reactComponentExpressionResult {
  if isReactRefreshComponentName(identifierText(name)) {
    return reactComponentExpressionYes
  }
  return reactComponentExpressionNo
}

// functionReactComponent judges a function expression by its own name.
func functionReactComponent(function *shimast.Node) reactComponentExpressionResult {
  if function.Kind == shimast.KindArrowFunction || function.Name() == nil {
    return reactComponentExpressionNeedName
  }
  return namedReactComponent(function.Name())
}

func (s *reactRefreshScan) isCallExpressionReactComponent(node *shimast.Node) reactComponentExpressionResult {
  hoc := s.hocName(node)
  if !s.validHOCs[hoc] {
    return reactComponentExpressionNo
  }
  if hoc != "memo" && hoc != "forwardRef" {
    return reactComponentExpressionYes
  }
  arguments := node.Arguments()
  if len(arguments) == 0 {
    return reactComponentExpressionNo
  }
  component := reactRefreshValue(arguments[0])
  switch component.Kind {
  case shimast.KindIdentifier:
    return namedReactComponent(component)
  case shimast.KindArrowFunction, shimast.KindFunctionExpression:
    return functionReactComponent(component)
  case shimast.KindCallExpression:
    return s.isCallExpressionReactComponent(component)
  }
  return reactComponentExpressionNo
}

// hocName returns the name of the wrapper that a call or a tagged template
// applies, also through further calls, as in `connect(a)(B)`. Of a member, as
// in `styled.b`, the object gives the name unless the property names a wrapper.
func (s *reactRefreshScan) hocName(node *shimast.Node) string {
  var callee *shimast.Node
  if node.Kind == shimast.KindTaggedTemplateExpression {
    callee = node.AsTaggedTemplateExpression().Tag
  } else {
    callee = node.Expression()
  }
  callee = reactRefreshValue(callee)
  switch callee.Kind {
  case shimast.KindCallExpression:
    return s.hocName(callee)
  case shimast.KindPropertyAccessExpression:
    if property := identifierText(callee.Name()); s.validHOCs[property] {
      return property
    }
    object := reactRefreshValue(callee.Expression())
    if object.Kind == shimast.KindCallExpression {
      return s.hocName(object)
    }
    return identifierText(object)
  }
  return identifierText(callee)
}

// isReactRefreshConstantExpression reports whether an expression without
// wrappers is a literal, a template or the result of an operator. `&&`, `||`,
// `??` and the comma hand on the value of an operand, and an assignment or an
// update writes, so none of these counts.
func isReactRefreshConstantExpression(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindStringLiteral,
    shimast.KindNumericLiteral,
    shimast.KindBigIntLiteral,
    shimast.KindRegularExpressionLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTemplateExpression,
    shimast.KindTrueKeyword,
    shimast.KindFalseKeyword,
    shimast.KindNullKeyword,
    shimast.KindTypeOfExpression,
    shimast.KindVoidExpression,
    shimast.KindDeleteExpression:
    return true
  case shimast.KindPrefixUnaryExpression:
    return !isUpdateOperator(node.AsPrefixUnaryExpression().Operator)
  case shimast.KindBinaryExpression:
    switch operator := node.AsBinaryExpression().OperatorToken.Kind; operator {
    case shimast.KindAmpersandAmpersandToken,
      shimast.KindBarBarToken,
      shimast.KindQuestionQuestionToken,
      shimast.KindCommaToken:
      return false
    default:
      return !isAssignmentOperator(operator)
    }
  }
  return false
}

// isCreateContextCall reports whether an expression without wrappers calls
// `createContext`, also as a member.
func isCreateContextCall(node *shimast.Node) bool {
  if node.Kind != shimast.KindCallExpression {
    return false
  }
  callee := reactRefreshValue(node.Expression())
  if callee.Kind == shimast.KindPropertyAccessExpression {
    callee = callee.Name()
  }
  return identifierText(callee) == "createContext"
}

func classHasRenderMethod(class *shimast.Node) bool {
  return slices.ContainsFunc(classMembers(class), func(member *shimast.Node) bool {
    return member.Kind == shimast.KindMethodDeclaration && identifierText(member.Name()) == "render"
  })
}

func init() {
  Register(onlyExportComponents{})
}
