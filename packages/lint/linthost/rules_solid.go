package linthost

import (
  "cmp"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

type solidRule struct {
  name string
}

func (r solidRule) Name() string { return "solid/" + r.name }

// DiagnosticTags leaves these findings untagged. Evaluating a dependency array
// can call functions, read getters or throw. The rule does not prove those
// effects are absent, so its rule-wide tag cannot promise safe deletion.
func (r solidRule) DiagnosticTags() []publicrule.DiagnosticTag {
  return nil
}
func (r solidRule) NeedsTypeChecker() bool {
  return r.name == "no-react-deps"
}

func (r solidRule) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (r solidRule) Check(ctx *Context, node *shimast.Node) {
  state := solidStateOf(ctx)
  if !state.hasSolid && r.name != "jsx-no-undef" {
    return
  }
  switch r.name {
  case "components-return-once":
    state.reportComponentsReturnOnce(ctx)
  case "event-handlers":
    state.reportEventHandlers(ctx)
  case "imports":
    state.reportImports(ctx)
  case "jsx-no-duplicate-props":
    state.reportDuplicateProps(ctx)
  case "jsx-no-script-url":
    state.reportScriptURLs(ctx)
  case "jsx-no-undef":
    state.reportJSXNoUndef(ctx)
  case "no-array-handlers":
    state.reportArrayHandlers(ctx)
  case "no-destructure":
    state.reportNoDestructure(ctx)
  case "no-innerhtml":
    state.reportInnerHTML(ctx)
  case "no-proxy-apis":
    state.reportProxyAPIs(ctx)
  case "no-react-deps":
    state.reportReactDeps(ctx)
  case "no-react-specific-props":
    state.reportReactSpecificProps(ctx)
  case "no-unknown-namespaces":
    state.reportUnknownNamespaces(ctx)
  case "prefer-classlist":
    state.reportPreferClassList(ctx)
  case "prefer-for":
    state.reportPreferFor(ctx)
  case "prefer-show":
    state.reportPreferShow(ctx)
  case "reactivity":
    state.reportReactivity(ctx)
  case "self-closing-comp":
    state.reportSelfClosing(ctx)
  case "style-prop":
    state.reportStyleProp(ctx)
  case "validate-jsx-nesting":
    state.reportValidateJSXNesting(ctx)
  }
}

type solidState struct {
  hasSolid bool

  imports      []*shimast.Node
  calls        []*shimast.Node
  newExprs     []*shimast.Node
  variables    []*shimast.Node
  functions    []*shimast.Node
  returns      []*shimast.Node
  jsxAttrs     []*shimast.Node
  jsxOpenings  []*shimast.Node
  jsxElements  []*shimast.Node
  jsxExprs     []*shimast.Node
  jsxSpreads   []*shimast.Node
  importedFrom map[string]string
  solidImport  map[string]string
  solidSymbols map[string]*shimast.Symbol
  // signals holds the declared name of each signal accessor.
  signals map[*shimast.Node]bool
}

// solidStateKey keeps the state of the typed rule apart from the one of the
// source rules, whose Context has no checker to resolve the imports with.
type solidStateKey struct{ typed bool }

// solidStateOf returns the state every rule of the family reads. No rule changes
// it, so the walk of a file builds it once.
func solidStateOf(ctx *Context) *solidState {
  key := solidStateKey{typed: ctx != nil && ctx.Checker != nil}
  if cached, ok := ctx.fileValue(key); ok {
    return cached.(*solidState)
  }
  state := collectSolidState(ctx)
  ctx.setFileValue(key, state)
  return state
}

func collectSolidState(ctx *Context) *solidState {
  state := &solidState{
    importedFrom: map[string]string{},
    solidImport:  map[string]string{},
    solidSymbols: map[string]*shimast.Symbol{},
    signals:      map[*shimast.Node]bool{},
  }
  if ctx == nil || ctx.File == nil {
    return state
  }
  for _, stmt := range ctx.File.Statements.Nodes {
    if stmt == nil || stmt.Kind != shimast.KindImportDeclaration {
      continue
    }
    state.imports = append(state.imports, stmt)
    state.collectImport(ctx, stmt)
  }
  nodes := fileNodesOf(ctx)
  state.calls = nodes.ofKind(shimast.KindCallExpression)
  state.newExprs = nodes.ofKind(shimast.KindNewExpression)
  state.variables = nodes.ofKind(shimast.KindVariableDeclaration)
  state.returns = nodes.ofKind(shimast.KindReturnStatement)
  state.jsxAttrs = nodes.ofKind(shimast.KindJsxAttribute)
  state.jsxElements = nodes.ofKind(shimast.KindJsxElement)
  state.jsxExprs = nodes.ofKind(shimast.KindJsxExpression)
  state.jsxSpreads = nodes.ofKind(shimast.KindJsxSpreadAttribute)
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindJsxOpeningElement,
    shimast.KindJsxSelfClosingElement,
  }, func(opening *shimast.Node) {
    state.jsxOpenings = append(state.jsxOpenings, opening)
  })
  forEachFileNodeOf(ctx, []shimast.Kind{
    shimast.KindFunctionDeclaration,
    shimast.KindFunctionExpression,
    shimast.KindArrowFunction,
  }, func(function *shimast.Node) {
    state.functions = append(state.functions, function)
  })
  for _, variable := range state.variables {
    state.collectSignal(variable)
  }
  return state
}

func (s *solidState) collectImport(ctx *Context, node *shimast.Node) {
  decl := node.AsImportDeclaration()
  if decl == nil {
    return
  }
  source := stringLiteralText(decl.ModuleSpecifier)
  if isSolidModuleSource(source) {
    s.hasSolid = true
  }
  if decl.ImportClause == nil {
    return
  }
  clause := decl.ImportClause.AsImportClause()
  if clause == nil {
    return
  }
  if name := identifierText(clause.Name()); name != "" {
    s.importedFrom[name] = source
    if isSolidModuleSource(source) {
      s.solidSymbols[name] = canonicalValueSymbol(ctx, clause.Name())
    }
  }
  bindings := clause.NamedBindings
  if bindings == nil {
    return
  }
  if bindings.Kind == shimast.KindNamespaceImport {
    namespace := bindings.AsNamespaceImport()
    if namespace == nil {
      return
    }
    local := identifierText(namespace.Name())
    if local != "" {
      s.importedFrom[local] = source
      if isSolidModuleSource(source) {
        s.solidSymbols[local] = canonicalValueSymbol(ctx, namespace.Name())
      }
    }
    return
  }
  if bindings.Kind != shimast.KindNamedImports {
    return
  }
  named := bindings.AsNamedImports()
  if named == nil || named.Elements == nil {
    return
  }
  for _, specNode := range named.Elements.Nodes {
    spec := specNode.AsImportSpecifier()
    if spec == nil {
      continue
    }
    imported := solidImportName(spec.PropertyName)
    local := identifierText(spec.Name())
    if imported == "" {
      imported = local
    }
    if local == "" {
      continue
    }
    s.importedFrom[local] = source
    if isSolidModuleSource(source) {
      s.solidImport[local] = imported
      s.solidSymbols[local] = canonicalValueSymbol(ctx, spec.Name())
    }
  }
}

// collectSignal records the accessor that `const [accessor] = createSignal()`
// binds.
func (s *solidState) collectSignal(node *shimast.Node) {
  decl := node.AsVariableDeclaration()
  if decl == nil {
    return
  }
  init := stripParens(decl.Initializer)
  if init == nil || init.Kind != shimast.KindCallExpression {
    return
  }
  initCall := init.AsCallExpression()
  if initCall == nil || s.callName(initCall) != "createSignal" {
    return
  }
  name := decl.Name()
  if name == nil || name.Kind != shimast.KindArrayBindingPattern {
    return
  }
  binding := name.AsBindingPattern()
  if binding == nil || binding.Elements == nil || len(binding.Elements.Nodes) == 0 {
    return
  }
  firstNode := binding.Elements.Nodes[0]
  if firstNode == nil || firstNode.Kind != shimast.KindBindingElement {
    return
  }
  first := firstNode.AsBindingElement()
  if first == nil {
    return
  }
  if identifierText(first.Name()) != "" {
    s.signals[first.Name()] = true
  }
}

func (s *solidState) reportImports(ctx *Context) {
  for _, node := range s.imports {
    decl := node.AsImportDeclaration()
    if decl == nil || decl.ImportClause == nil {
      continue
    }
    source := stringLiteralText(decl.ModuleSpecifier)
    if !isSolidSource(source) {
      continue
    }
    clause := decl.ImportClause.AsImportClause()
    if clause == nil || clause.NamedBindings == nil || clause.NamedBindings.Kind != shimast.KindNamedImports {
      continue
    }
    named := clause.NamedBindings.AsNamedImports()
    if named == nil || named.Elements == nil {
      continue
    }
    for _, specNode := range named.Elements.Nodes {
      spec := specNode.AsImportSpecifier()
      imported := ""
      if spec != nil {
        imported = solidImportName(spec.PropertyName)
        if imported == "" {
          imported = identifierText(spec.Name())
        }
      }
      correct := solidPreferredSource(imported)
      if correct == "" || correct == source {
        continue
      }
      message := "Import `" + imported + "` from `" + correct + "`."
      edits := solidImportSourceEdits(
        ctx.File,
        clause,
        named,
        decl.ModuleSpecifier,
        correct,
        specNode,
        s.solidNamedImportFrom(correct, clause.IsTypeOnly()),
      )
      ctx.ReportFix(specNode, message, edits...)
    }
  }
}

// solidNamedImportFrom returns the file's named-import list for `source`, or
// nil when the file has none. It is how the fix finds a declaration to move a
// misrouted specifier INTO, which is what upstream's `appendImports` does and
// what the rule's published description means by merging.
//
// A declaration carrying a default binding is skipped: appending there is legal
// but rewrites a line the user did not ask about, and the synthesized path
// covers the case without touching it.
//
// `typeOnly` must match the declaration the specifier is leaving. A value
// import appended into `import type { … }` becomes unusable as a value
// (TS1361), and a type import appended into a value declaration survives into
// the emitted JavaScript under `verbatimModuleSyntax`. Neither is a formatting
// difference, so the two kinds never share a destination.
func (s *solidState) solidNamedImportFrom(source string, typeOnly bool) *shimast.NamedImports {
  for _, node := range s.imports {
    decl := node.AsImportDeclaration()
    if decl == nil || decl.ImportClause == nil {
      continue
    }
    if stringLiteralText(decl.ModuleSpecifier) != source {
      continue
    }
    clause := decl.ImportClause.AsImportClause()
    if clause == nil || clause.Name() != nil || clause.IsTypeOnly() != typeOnly ||
      clause.NamedBindings == nil ||
      clause.NamedBindings.Kind != shimast.KindNamedImports {
      continue
    }
    if named := clause.NamedBindings.AsNamedImports(); named != nil &&
      named.Elements != nil && len(named.Elements.Nodes) > 0 {
      return named
    }
  }
  return nil
}

// solidImportSourceEdits relocates one misrouted specifier to its canonical
// module.
//
// Three shapes, because a specifier can be alone or not and the destination can
// exist or not:
//
//  1. The specifier is the declaration's only binding, so the declaration IS the
//     import: rewrite its module specifier in place. The narrowest edit, and the
//     only one the rule used to make.
//  2. The specifier has siblings and a declaration from the correct source
//     already exists: cut the specifier out and append it there, which is the
//     merge the rule's description promises and upstream's `appendImports`
//     performs.
//  3. The specifier has siblings and no such declaration exists: cut it out and
//     synthesize one directly above the declaration it left.
//
// Returning nil for every shape but the first is what made the rule report the
// most ordinary import in a Solid file — `import { createEffect, render } from
// "solid-js"` — with a message and no fix.
func solidImportSourceEdits(
  file *shimast.SourceFile,
  clause *shimast.ImportClause,
  named *shimast.NamedImports,
  moduleSpecifier *shimast.Node,
  correct string,
  specNode *shimast.Node,
  destination *shimast.NamedImports,
) []TextEdit {
  if clause == nil || named == nil || named.Elements == nil || file == nil {
    return nil
  }
  // "Alone" means alone among the NAMED bindings. A default binding beside them
  // does not make the specifier a sibling of anything, but it does decide how
  // much has to be cut, which is why the two are tracked apart.
  alone := len(named.Elements.Nodes) == 1
  bare := clause.Name() == nil
  // The destination is consulted BEFORE the in-place rewrite, or the rewrite
  // wins on a file that already imports from the correct module and leaves two
  // declarations of it — the duplicate the rule's own description promises to
  // avoid.
  if destination != nil {
    insert, ok := solidAppendPoint(file, destination)
    if !ok {
      return nil
    }
    cut, text, ok := solidBindingCut(file, clause, named, specNode)
    if !ok {
      return nil
    }
    // Disjoint: the cut lies in this declaration and the append in another.
    return []TextEdit{cut, {Pos: insert, End: insert, Text: ", " + text}}
  }
  if alone && bare {
    // The declaration IS the import, so retarget it where it stands. The
    // narrowest edit available, and the only one the rule used to make.
    pos, end, ok := solidQuotedTextRange(file, moduleSpecifier)
    if !ok {
      return nil
    }
    return []TextEdit{{Pos: pos, End: end, Text: correct}}
  }
  cut, text, ok := solidBindingCut(file, clause, named, specNode)
  if !ok {
    return nil
  }
  declaration, ok := solidDeclarationStart(file, clause)
  if !ok {
    return nil
  }
  quote := solidQuoteCharacter(file, moduleSpecifier)
  // A type-only declaration synthesizes a type-only one. Dropping the keyword
  // emits a runtime import under `verbatimModuleSyntax` for a symbol that has
  // no runtime existence.
  keyword := "import "
  if clause.IsTypeOnly() {
    keyword = "import type "
  }
  line := keyword + "{ " + text + " } from " + quote + correct + quote + ";" +
    cmp.Or(unicornTemplateIndentFirstEOL(file.Text()), "\n")
  return []TextEdit{{Pos: declaration, End: declaration, Text: line}, cut}
}

// solidBindingCut removes the misrouted specifier from its declaration and
// reports the text removed, in whichever of three shapes the declaration is.
//
// With named siblings it takes the specifier and one comma. Alone beside a
// DEFAULT binding it takes the braces too, because `import Solid, {} from` is
// not what anyone meant. Alone with no default the specifier IS the whole
// declaration, so the declaration goes — leaving `import {} from "solid-js";`
// behind would be a statement importing nothing.
func solidBindingCut(
  file *shimast.SourceFile,
  clause *shimast.ImportClause,
  named *shimast.NamedImports,
  specNode *shimast.Node,
) (TextEdit, string, bool) {
  if len(named.Elements.Nodes) > 1 {
    return solidSpecifierCut(file, named, specNode)
  }
  pos, end := tokenRange(file, specNode)
  if pos < 0 || end < pos || end > len(file.Text()) {
    return TextEdit{}, "", false
  }
  if name := clause.Name(); name != nil {
    from := name.End()
    to := named.AsNode().End()
    if from < 0 || to > len(file.Text()) || from >= to {
      return TextEdit{}, "", false
    }
    return solidCutAround(file, from, to, pos, end)
  }
  from, to, ok := solidDeclarationRange(file, clause)
  if !ok {
    return TextEdit{}, "", false
  }
  return solidCutAround(file, from, to, pos, end)
}

// solidCutAround removes [from, to), of which only the specifier's own
// [pos, end) moves elsewhere. It declines when a comment lies in the rest,
// because nothing would keep it.
func solidCutAround(file *shimast.SourceFile, from, to, pos, end int) (TextEdit, string, bool) {
  src := file.Text()
  if hasCommentBetween(src, from, pos) || hasCommentBetween(src, end, to) {
    return TextEdit{}, "", false
  }
  return TextEdit{Pos: from, End: to, Text: spliceText(src, from, to, "")}, src[pos:end], true
}

// solidDeclarationRange bounds the whole import declaration owning `clause`,
// including the line break after it so removing the declaration does not leave
// a blank line where it stood.
func solidDeclarationRange(file *shimast.SourceFile, clause *shimast.ImportClause) (int, int, bool) {
  node := clause.AsNode()
  if node == nil || node.Parent == nil {
    return 0, 0, false
  }
  text := file.Text()
  pos := shimscanner.SkipTrivia(text, node.Parent.Pos())
  end := node.Parent.End()
  if pos < 0 || end < pos || end > len(text) {
    return 0, 0, false
  }
  if end < len(text) && text[end] == '\r' {
    end++
  }
  if end < len(text) && text[end] == '\n' {
    end++
  }
  return pos, end, true
}

// solidSpecifierCut removes one specifier from a named-import list along with
// the comma that joined it, and reports the text it removed so a caller can put
// it somewhere else.
//
// The comma taken is the one BEFORE the specifier when it has a predecessor,
// and the one after when it is first. Taking the wrong side leaves either a
// leading or a doubled comma, both of which are parse errors rather than
// cosmetic damage.
func solidSpecifierCut(
  file *shimast.SourceFile,
  named *shimast.NamedImports,
  specNode *shimast.Node,
) (TextEdit, string, bool) {
  nodes := named.Elements.Nodes
  index := -1
  for i, node := range nodes {
    if node == specNode {
      index = i
      break
    }
  }
  if index < 0 || len(nodes) < 2 {
    return TextEdit{}, "", false
  }
  pos, end := tokenRange(file, specNode)
  if pos < 0 || end < pos {
    return TextEdit{}, "", false
  }
  src := file.Text()
  if index > 0 {
    previousEnd := nodes[index-1].End()
    if previousEnd < 0 || previousEnd > pos {
      return TextEdit{}, "", false
    }
    return solidCutAround(file, previousEnd, end, pos, end)
  }
  nextPos := shimscanner.SkipTrivia(src, nodes[index+1].Pos())
  if nextPos < end || nextPos > len(src) {
    return TextEdit{}, "", false
  }
  return solidCutAround(file, pos, nextPos, pos, end)
}

// solidAppendPoint returns the offset just past a named-import list's last
// specifier, where a relocated one is appended.
func solidAppendPoint(file *shimast.SourceFile, named *shimast.NamedImports) (int, bool) {
  nodes := named.Elements.Nodes
  if len(nodes) == 0 {
    return 0, false
  }
  end := nodes[len(nodes)-1].End()
  if end < 0 || end > len(file.Text()) {
    return 0, false
  }
  return end, true
}

// solidDeclarationStart returns the offset of the `import` keyword owning
// `clause`, which is where a synthesized declaration is inserted so it lands on
// its own line directly above.
func solidDeclarationStart(file *shimast.SourceFile, clause *shimast.ImportClause) (int, bool) {
  node := clause.AsNode()
  if node == nil || node.Parent == nil {
    return 0, false
  }
  pos := shimscanner.SkipTrivia(file.Text(), node.Parent.Pos())
  if pos < 0 || pos > len(file.Text()) {
    return 0, false
  }
  return pos, true
}

// solidQuoteCharacter returns the quote the file already used for this module
// specifier, so a synthesized import matches the surrounding style instead of
// fighting `format/quotes`.
func solidQuoteCharacter(file *shimast.SourceFile, moduleSpecifier *shimast.Node) string {
  pos, end := tokenRange(file, moduleSpecifier)
  if pos < 0 || end-pos < 2 {
    return "\""
  }
  if quote := file.Text()[pos]; quote == '\'' || quote == '"' {
    return string(quote)
  }
  return "\""
}

// solidQuotedTextRange returns the byte range of the text inside a string
// literal's quotes, so a rewrite replaces the contents and leaves the
// surrounding quote characters exactly as the author wrote them. Reports false
// for anything that is not a plainly quoted literal, such as a
// parse-recovered node with no closing quote.
func solidQuotedTextRange(file *shimast.SourceFile, node *shimast.Node) (int, int, bool) {
  pos, end := tokenRange(file, node)
  if pos < 0 || end-pos < 2 {
    return 0, 0, false
  }
  src := file.Text()
  quote := src[pos]
  if quote != '"' && quote != '\'' {
    return 0, 0, false
  }
  if src[end-1] != quote {
    return 0, 0, false
  }
  return pos + 1, end - 1, true
}

func (s *solidState) reportNoDestructure(ctx *Context) {
  for _, fn := range s.functions {
    if !solidFunctionHasJSX(fn) || functionIsInsideJSX(fn) || len(fn.Parameters()) != 1 {
      continue
    }
    param := fn.Parameters()[0].AsParameterDeclaration()
    if param != nil && param.Name() != nil && param.Name().Kind == shimast.KindObjectBindingPattern {
      ctx.Report(param.Name(), "Destructuring component props breaks Solid reactivity; use property access instead.")
    }
  }
}

func (s *solidState) reportComponentsReturnOnce(ctx *Context) {
  for _, fn := range s.functions {
    if !solidFunctionHasJSX(fn) || functionIsInsideJSX(fn) || !solidFunctionLooksComponent(fn) {
      continue
    }
    returns := solidReturnsInFunction(fn)
    if len(returns) <= 1 {
      continue
    }
    for _, ret := range returns[:len(returns)-1] {
      ctx.Report(ret, "Solid components run once; move early return conditions inside JSX.")
    }
    last := returns[len(returns)-1].AsReturnStatement()
    if last == nil {
      continue
    }
    if value := stripParens(last.Expression); solidIsConditional(value) {
      ctx.Report(value, "Move conditional component returns inside JSX.")
    }
  }
}

func (s *solidState) reportInnerHTML(ctx *Context) {
  for _, attr := range s.jsxAttrs {
    name := solidJSXAttrName(attr)
    if name == "innerHTML" || name == "dangerouslySetInnerHTML" {
      ctx.Report(attr, "Avoid innerHTML in Solid JSX.")
    }
  }
}

func (s *solidState) reportEventHandlers(ctx *Context) {
  for _, attr := range s.jsxAttrs {
    if !solidAttrOnDOM(attr) {
      continue
    }
    name := solidJSXAttrName(attr)
    if len(name) > 2 && strings.HasPrefix(name, "on") && name[2] >= 'a' && name[2] <= 'z' {
      ctx.Report(attr, "Use Solid event handler casing such as onClick or the on: namespace.")
    }
  }
}

func (s *solidState) reportArrayHandlers(ctx *Context) {
  for _, attr := range s.jsxAttrs {
    if !solidAttrOnDOM(attr) {
      continue
    }
    name := solidJSXAttrName(attr)
    if !(strings.HasPrefix(name, "on") || strings.HasPrefix(name, "on:")) {
      continue
    }
    expr := solidJSXAttrExpression(attr)
    if expr != nil && expr.Kind == shimast.KindArrayLiteralExpression {
      ctx.Report(attr, "Passing an array as an event handler is type-unsafe.")
    }
  }
}

func (s *solidState) reportJSXNoUndef(ctx *Context) {
  if !s.hasSolid {
    return
  }
  for _, opening := range s.jsxOpenings {
    tag := solidJSXOpeningTag(opening)
    if tag == "" || solidIsDOMTag(tag) || strings.Contains(tag, ".") {
      continue
    }
    if !ctx.reactDeclaredNames()[tag] {
      ctx.Report(opening, "JSX component is not defined.")
    }
  }
}

func (s *solidState) reportDuplicateProps(ctx *Context) {
  for _, opening := range s.jsxOpenings {
    seen := map[string]bool{}
    solidEachProp(opening, func(name string, node *shimast.Node) {
      // Solid lowers the name of an event, and reads `on:click` as one too.
      if strings.HasPrefix(name, "on") {
        name = strings.ToLower(name)
        for _, namespace := range []string{"on:", "oncapture:"} {
          if event, ok := strings.CutPrefix(name, namespace); ok {
            name = "on" + event
          }
        }
      }
      if seen[name] {
        ctx.Report(node, "Duplicate JSX props are not allowed.")
      }
      seen[name] = true
    })
    contents := 0
    for _, held := range []bool{
      seen["children"],
      seen["innerHTML"],
      seen["textContent"],
      opening.Kind == shimast.KindJsxOpeningElement && len(opening.Parent.Children().Nodes) != 0,
    } {
      if held {
        contents++
      }
    }
    if contents > 1 {
      ctx.Report(opening, "Give a JSX element its content in one way: children, `innerHTML` or `textContent`.")
    }
  }
}

func (s *solidState) reportScriptURLs(ctx *Context) {
  for _, attr := range s.jsxAttrs {
    value := solidJSXAttrString(attr)
    if value == "" {
      continue
    }
    normalized := strings.ToLower(strings.TrimLeft(value, " \t\r\n"))
    normalized = strings.ReplaceAll(normalized, "\n", "")
    normalized = strings.ReplaceAll(normalized, "\r", "")
    normalized = strings.ReplaceAll(normalized, "\t", "")
    if strings.HasPrefix(normalized, "javascript:") {
      ctx.Report(attr, "Do not use javascript: URLs in JSX.")
    }
  }
}

func (s *solidState) reportReactSpecificProps(ctx *Context) {
  for _, attr := range s.jsxAttrs {
    if !solidAttrOnDOM(attr) {
      continue
    }
    // A component may have a `className` of its own, which a rename would break.
    switch solidJSXAttrName(attr) {
    case "className":
      ctx.ReportFix(
        attr,
        "Use Solid's `class` prop instead of `className`.",
        solidAttrRenameEdits(ctx.File, attr, "class")...,
      )
    case "htmlFor":
      ctx.ReportFix(
        attr,
        "Use Solid's `for` prop instead of `htmlFor`.",
        solidAttrRenameEdits(ctx.File, attr, "for")...,
      )
    case "key":
      ctx.Report(attr, "DOM elements in Solid do not need React-style `key` props.")
    }
  }
}

// solidAttrRenameEdits rewrites a JSX attribute's name token and nothing else.
//
// Solid's DOM aliases map `className` to `class` and `htmlFor` to `for`.
// The edit preserves the source following the name, including string,
// expression-container and shorthand-boolean attribute shapes. This helper
// does not evaluate the attribute or establish rendered equivalence for every
// possible value and surrounding prop combination.
//
// The `key` arm has no counterpart here: the caller reports React-style `key`
// without offering a rename or deletion. It does not prove that the DOM cannot
// expose a `key` attribute.
//
// Returns nil when the name token cannot be located or the element already has
// a prop of the new name, which downgrades the caller to a plain diagnostic.
func solidAttrRenameEdits(file *shimast.SourceFile, attrNode *shimast.Node, name string) []TextEdit {
  attr := attrNode.AsJsxAttribute()
  if attr == nil || solidOpeningHasAttr(attrNode.Parent.Parent, name) {
    return nil
  }
  pos, end := tokenRange(file, attr.Name())
  if pos < 0 {
    return nil
  }
  return []TextEdit{{Pos: pos, End: end, Text: name}}
}

func (s *solidState) reportUnknownNamespaces(ctx *Context) {
  for _, attr := range s.jsxAttrs {
    name := solidJSXAttrName(attr)
    idx := strings.IndexByte(name, ':')
    if idx < 0 {
      continue
    }
    namespace := name[:idx]
    if !solidAttrOnDOM(attr) {
      ctx.Report(attr, "Namespaced props have no effect on Solid components.")
      continue
    }
    if !solidKnownNamespace(namespace) {
      ctx.Report(attr, "Unknown Solid JSX namespace.")
    }
  }
}

func (s *solidState) reportReactDeps(ctx *Context) {
  for _, node := range s.calls {
    call := node.AsCallExpression()
    if call == nil || call.Arguments == nil || len(call.Arguments.Nodes) != 2 {
      continue
    }
    name := s.solidTrackedCallName(ctx, call)
    if name != "createEffect" && name != "createMemo" {
      continue
    }
    first := stripParens(call.Arguments.Nodes[0])
    second := stripParens(call.Arguments.Nodes[1])
    if solidIsFunction(first) && len(first.Parameters()) == 0 && second != nil && second.Kind == shimast.KindArrayLiteralExpression {
      ctx.Report(second, "Solid automatically tracks dependencies; remove React-style dependency arrays.")
    }
  }
}

// solidTrackedCallName returns the canonical Solid name only when the call is
// proven to come from a Solid module binding. A same-named local helper cannot
// be treated as a Solid primitive merely because the file imports another Solid
// symbol. Findings remain untagged because argument evaluation can have effects.
func (s *solidState) solidTrackedCallName(ctx *Context, call *shimast.CallExpression) string {
  if ctx == nil || call == nil {
    return ""
  }
  expr := stripParens(call.Expression)
  if expr == nil {
    return ""
  }
  if name := identifierText(expr); name != "" {
    if s.solidSymbols[name] == nil || canonicalValueSymbol(ctx, expr) != s.solidSymbols[name] {
      return ""
    }
    return s.solidImport[name]
  }
  if expr.Kind != shimast.KindPropertyAccessExpression {
    return ""
  }
  access := expr.AsPropertyAccessExpression()
  if access == nil {
    return ""
  }
  object := stripParens(access.Expression)
  local := identifierText(object)
  if !isSolidModuleSource(s.importedFrom[local]) ||
    s.solidSymbols[local] == nil ||
    canonicalValueSymbol(ctx, object) != s.solidSymbols[local] {
    return ""
  }
  return identifierText(access.Name())
}

func (s *solidState) reportProxyAPIs(ctx *Context) {
  for _, node := range s.imports {
    decl := node.AsImportDeclaration()
    if decl != nil && stringLiteralText(decl.ModuleSpecifier) == "solid-js/store" {
      ctx.Report(node, "Solid store APIs use Proxies.")
    }
  }
  for _, node := range s.newExprs {
    if readsGlobal(ctx, node.Expression(), "Proxy") != "" {
      ctx.Report(node, "Proxy is incompatible with proxy-free Solid targets.")
    }
  }
  for _, node := range s.calls {
    call := node.AsCallExpression()
    if call == nil {
      continue
    }
    if readsGlobalMember(ctx, call.Expression, "Proxy", "revocable") {
      ctx.Report(node, "Avoid Proxy-based Solid APIs.")
    }
    if s.callsSolid(call, "mergeProps") && call.Arguments != nil {
      for _, argument := range call.Arguments.Nodes {
        if solidMergesThroughProxy(ctx, argument) {
          ctx.Report(argument, "`mergeProps` makes a Proxy of a function or an unknown object.")
        }
      }
    }
  }
  // Solid spreads the value of a call or a member through a Proxy, to track it.
  for _, spread := range s.jsxSpreads {
    walkDescendants(spread, func(child *shimast.Node) {
      switch child.Kind {
      case shimast.KindPropertyAccessExpression, shimast.KindElementAccessExpression, shimast.KindCallExpression:
        ctx.Report(child, "A call or a member in a JSX spread makes Solid use a Proxy.")
      }
    })
  }
}

// callsSolid reports whether call calls the export name of a Solid module.
func (s *solidState) callsSolid(call *shimast.CallExpression, name string) bool {
  callee := stripParens(call.Expression)
  if local := identifierText(callee); local != "" {
    return s.solidImport[local] == name
  }
  return callee.Kind == shimast.KindPropertyAccessExpression &&
    identifierText(callee.Name()) == name &&
    isSolidModuleSource(s.importedFrom[identifierText(callee.Expression())])
}

// solidMergesThroughProxy reports whether `mergeProps` needs a Proxy for an
// argument: a function, or a value whose origin the file does not show. A name
// with `props` in it stands for the props of a component, which need none.
func solidMergesThroughProxy(ctx *Context, argument *shimast.Node) bool {
  if argument.Kind == shimast.KindSpreadElement {
    return true
  }
  value := stripParens(argument)
  for seen := map[*shimast.Node]bool{}; value.Kind == shimast.KindIdentifier && !seen[value]; {
    seen[value] = true
    binding := lexicalScopesOf(ctx, value).bindingOf(value)
    if binding == nil {
      break
    }
    if solidIsFunction(binding.declaration) {
      return true
    }
    switch binding.declaration.Kind {
    case shimast.KindClassDeclaration, shimast.KindImportClause, shimast.KindImportSpecifier, shimast.KindNamespaceImport:
      return false
    case shimast.KindVariableDeclaration:
      initializer := binding.declaration.Initializer()
      if initializer != nil && binding.declaration.Name() == binding.name && !securityFactsOf(ctx).writes(ctx, binding) {
        value = stripParens(initializer)
      }
    }
  }
  name := identifierText(value)
  return solidIsFunction(value) ||
    name != "" && !strings.Contains(name, "props") && !strings.Contains(name, "Props")
}

func (s *solidState) reportPreferClassList(ctx *Context) {
  for _, attr := range s.jsxAttrs {
    name := solidJSXAttrName(attr)
    if name != "class" && name != "className" {
      continue
    }
    // An attribute stands in the attribute list of its element.
    if solidOpeningHasAttr(attr.Parent.Parent, "classList") {
      continue
    }
    expr := solidJSXAttrExpression(attr)
    if expr == nil || expr.Kind != shimast.KindCallExpression {
      continue
    }
    call := expr.AsCallExpression()
    if call == nil || call.Arguments == nil || len(call.Arguments.Nodes) != 1 {
      continue
    }
    callee := identifierText(stripParens(call.Expression))
    arg := stripParens(call.Arguments.Nodes[0])
    if (callee == "cn" || callee == "clsx" || callee == "classnames") && arg != nil && arg.Kind == shimast.KindObjectLiteralExpression {
      ctx.Report(attr, "Use Solid's classList prop instead of a classnames helper.")
    }
  }
}

func (s *solidState) reportPreferFor(ctx *Context) {
  for _, node := range s.calls {
    call := node.AsCallExpression()
    if call == nil || call.Arguments == nil || len(call.Arguments.Nodes) != 1 {
      continue
    }
    if !solidCallPropertyName(call, "map") || !solidIsFunction(stripParens(call.Arguments.Nodes[0])) {
      continue
    }
    if _, parent := outsideWrappers(node); parent != nil && parent.Kind == shimast.KindJsxExpression && solidIsChildExpression(parent) {
      ctx.Report(node, "Use Solid's <For> component for rendering lists.")
    }
  }
}

func (s *solidState) reportPreferShow(ctx *Context) {
  for _, node := range s.jsxExprs {
    expr := node.AsJsxExpression()
    if expr == nil || expr.Expression == nil {
      continue
    }
    inner := stripParens(expr.Expression)
    if solidIsChildExpression(node) && solidShowsConditionally(inner) {
      ctx.Report(inner, "Use Solid's <Show> component for conditional JSX.")
    }
  }
}

// solidShowsConditionally reports whether an expression renders an element, or
// a value whose name hides one, only when its condition holds.
func solidShowsConditionally(node *shimast.Node) bool {
  shows := func(arm *shimast.Node) bool {
    arm = unwrapReferenceExpression(arm)
    if arm == nil {
      return false
    }
    switch arm.Kind {
    case shimast.KindJsxElement, shimast.KindJsxSelfClosingElement, shimast.KindJsxFragment:
      return true
    }
    return identifierText(arm) != "" && !readsUndefined(arm)
  }
  switch node.Kind {
  case shimast.KindConditionalExpression:
    conditional := node.AsConditionalExpression()
    return shows(conditional.WhenTrue) || shows(conditional.WhenFalse)
  case shimast.KindBinaryExpression:
    binary := node.AsBinaryExpression()
    return binary.OperatorToken.Kind == shimast.KindAmpersandAmpersandToken && shows(binary.Right)
  }
  return false
}

// solidIsChildExpression reports whether a JSX container is a child of an
// element and not the value of an attribute.
func solidIsChildExpression(container *shimast.Node) bool {
  if container.Parent == nil {
    return false
  }
  return container.Parent.Kind == shimast.KindJsxElement || container.Parent.Kind == shimast.KindJsxFragment
}

func (s *solidState) reportReactivity(ctx *Context) {
  for _, node := range s.calls {
    call := node.AsCallExpression()
    if call == nil || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
      continue
    }
    name := s.callName(call)
    if (name == "createEffect" || name == "createMemo" || name == "createComputed") && solidIsAsyncFunction(stripParens(call.Arguments.Nodes[0])) {
      ctx.Report(call.Arguments.Nodes[0], "Solid tracked scopes should not be async.")
    }
  }
  for _, node := range s.variables {
    decl := node.AsVariableDeclaration()
    if decl != nil && decl.Name() != nil && decl.Name().Kind == shimast.KindObjectBindingPattern && identifierText(stripParens(decl.Initializer)) == "props" {
      ctx.Report(decl.Name(), "Destructuring props breaks Solid reactivity.")
    }
  }
  for _, jsxExpr := range s.jsxExprs {
    expr := jsxExpr.AsJsxExpression()
    if expr == nil || expr.Expression == nil {
      continue
    }
    accessor := stripParens(expr.Expression)
    if len(s.signals) == 0 || identifierText(accessor) == "" {
      continue
    }
    if binding := lexicalScopesOf(ctx, accessor).bindingOf(accessor); binding != nil && s.signals[binding.name] {
      ctx.Report(expr.Expression, "Call Solid signal accessors inside JSX so updates are tracked.")
    }
  }
}

func (s *solidState) reportSelfClosing(ctx *Context) {
  for _, node := range s.jsxElements {
    elem := node.AsJsxElement()
    if elem == nil || elem.OpeningElement == nil || elem.Children == nil {
      continue
    }
    if solidJSXChildrenEmpty(ctx.File, elem.Children.Nodes) {
      ctx.Report(elem.OpeningElement, "Empty Solid JSX elements should be self-closing.")
    }
  }
}

func (s *solidState) reportStyleProp(ctx *Context) {
  for _, attr := range s.jsxAttrs {
    if solidJSXAttrName(attr) != "style" {
      continue
    }
    expr := solidJSXAttrExpression(attr)
    if solidJSXAttrString(attr) != "" || expr != nil && expr.Kind == shimast.KindTemplateExpression {
      ctx.Report(attr, "Use an object for Solid style props instead of a string.")
      continue
    }
    if expr == nil || expr.Kind != shimast.KindObjectLiteralExpression {
      continue
    }
    obj := expr.AsObjectLiteralExpression()
    if obj == nil || obj.Properties == nil {
      continue
    }
    for _, propNode := range obj.Properties.Nodes {
      if propNode == nil || propNode.Kind != shimast.KindPropertyAssignment {
        continue
      }
      prop := propNode.AsPropertyAssignment()
      if prop == nil {
        continue
      }
      name, _ := staticPropertyName(prop.Name())
      // A custom property is case-sensitive and keeps the case of its name.
      if !strings.HasPrefix(name, "--") && strings.ContainsAny(name, "ABCDEFGHIJKLMNOPQRSTUVWXYZ") {
        ctx.Report(prop.Name(), "Use kebab-case CSS property names in Solid style objects.")
      }
      if solidNumericLiteralNonZero(prop.Initializer) && solidLengthStyleName(name) {
        ctx.Report(prop.Initializer, "Numeric Solid style values need explicit units.")
      }
    }
  }
}

// reportValidateJSXNesting flags JSX elements nested in HTML-illegal ways.
//
// The HTML parsing algorithm aborts certain nestings (a `<p>` inside another
// `<p>`, a `<div>` inside `<p>`, an anchor inside an anchor, an interactive
// inside `<button>`) and silently restructures the DOM at runtime, so the
// rendered tree never matches the JSX. The baseline subset matches the
// upstream `solid/validate-jsx-nesting` rule's HTML5 phrasing-content and
// interactive-content checks; anything more nuanced (transparent content
// models, table-section sequencing) is left to the upstream rule.
//
// For each container element of interest the rule scans descendants until it
// crosses into another function boundary, and reports each forbidden child at
// the offending element so the diagnostic points at the inner tag rather than
// the outer container.
func (s *solidState) reportValidateJSXNesting(ctx *Context) {
  for _, opening := range s.jsxOpenings {
    // The parent of a self-closing element is the element around it.
    if opening.Kind != shimast.KindJsxOpeningElement {
      continue
    }
    parentTag := solidJSXOpeningTag(opening)
    forbidden := solidJSXForbiddenChildren(parentTag)
    if len(forbidden) == 0 {
      continue
    }
    container := opening.Parent
    if container == nil || container.Kind != shimast.KindJsxElement {
      continue
    }
    elem := container.AsJsxElement()
    if elem == nil || elem.Children == nil {
      continue
    }
    for _, child := range elem.Children.Nodes {
      solidWalkJSXChildren(child, func(child *shimast.Node) {
        childOpening := solidJSXChildOpening(child)
        if childOpening == nil {
          return
        }
        childTag := solidJSXOpeningTag(childOpening)
        if !forbidden[childTag] {
          return
        }
        ctx.Report(childOpening, "JSX <"+childTag+"> cannot be nested inside <"+parentTag+">.")
      })
    }
  }
}

// solidJSXForbiddenChildren returns the set of HTML tag names that may not
// appear as descendants of the given container tag. A capitalized tag names a
// component, whose elements the file does not show.
func solidJSXForbiddenChildren(parent string) map[string]bool {
  switch parent {
  case "p":
    return map[string]bool{
      "div": true, "p": true, "table": true, "form": true,
      "ul": true, "ol": true, "dl": true, "hr": true,
      "pre": true, "blockquote": true,
    }
  case "a":
    return map[string]bool{"a": true}
  case "button":
    return map[string]bool{
      "button": true, "input": true,
      "select": true, "textarea": true,
    }
  }
  return nil
}

// solidJSXChildOpening returns the opening node of a JSX child if the child
// is itself a JSX element. Self-closing elements are their own opening node;
// element/fragment containers expose the opening through `OpeningElement`.
func solidJSXChildOpening(node *shimast.Node) *shimast.Node {
  if node == nil {
    return nil
  }
  switch node.Kind {
  case shimast.KindJsxElement:
    elem := node.AsJsxElement()
    if elem == nil {
      return nil
    }
    return elem.OpeningElement
  case shimast.KindJsxSelfClosingElement:
    return node
  }
  return nil
}

// solidWalkJSXChildren visits every JSX-descendant of node, stopping at
// function boundaries so the outer container does not own JSX rendered inside
// a nested component. JSX expression containers are entered so JSX returned
// from `{cond ? <a /> : <b />}` is still inspected.
func solidWalkJSXChildren(node *shimast.Node, visit func(*shimast.Node)) {
  if node == nil {
    return
  }
  visit(node)
  if solidIsFunction(node) {
    return
  }
  node.ForEachChild(func(child *shimast.Node) bool {
    solidWalkJSXChildren(child, visit)
    return false
  })
}

func (s *solidState) callName(call *shimast.CallExpression) string {
  if call == nil {
    return ""
  }
  expr := stripParens(call.Expression)
  if expr == nil {
    return ""
  }
  if name := identifierText(expr); name != "" {
    if imported := s.solidImport[name]; imported != "" {
      return imported
    }
    return name
  }
  if expr.Kind == shimast.KindPropertyAccessExpression {
    access := expr.AsPropertyAccessExpression()
    return identifierText(access.Name())
  }
  return ""
}

func solidImportName(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  if name := identifierText(node); name != "" {
    return name
  }
  return stringLiteralText(node)
}

func solidFunctionName(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  switch node.Kind {
  case shimast.KindFunctionDeclaration:
    decl := node.AsFunctionDeclaration()
    if decl != nil {
      return identifierText(decl.Name())
    }
  case shimast.KindFunctionExpression:
    // Without a name of its own it takes the name of its variable.
    if name := identifierText(node.AsFunctionExpression().Name()); name != "" {
      return name
    }
  }
  if node.Parent != nil && node.Parent.Kind == shimast.KindVariableDeclaration {
    return identifierText(node.Parent.AsVariableDeclaration().Name())
  }
  return ""
}

func solidFunctionLooksComponent(node *shimast.Node) bool {
  name := solidFunctionName(node)
  return name != "" && name[0] >= 'A' && name[0] <= 'Z'
}

func solidFunctionHasJSX(node *shimast.Node) bool {
  found := false
  walkDescendants(node, func(child *shimast.Node) {
    if child != nil && (child.Kind == shimast.KindJsxElement || child.Kind == shimast.KindJsxSelfClosingElement || child.Kind == shimast.KindJsxFragment) {
      found = true
    }
  })
  return found
}

func functionIsInsideJSX(node *shimast.Node) bool {
  for cur := node.Parent; cur != nil; cur = cur.Parent {
    if cur.Kind == shimast.KindJsxExpression {
      return true
    }
  }
  return false
}

func solidReturnsInFunction(node *shimast.Node) []*shimast.Node {
  body := node.Body()
  if body == nil {
    return nil
  }
  returns := []*shimast.Node{}
  walkDescendants(body, func(child *shimast.Node) {
    if child == nil || child.Kind != shimast.KindReturnStatement {
      return
    }
    for cur := child.Parent; cur != nil && cur != body; cur = cur.Parent {
      if solidIsFunction(cur) {
        return
      }
    }
    returns = append(returns, child)
  })
  return returns
}

func solidIsFunction(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindArrowFunction:
    return true
  }
  return false
}

func solidIsAsyncFunction(node *shimast.Node) bool {
  if !solidIsFunction(node) {
    return false
  }
  return hasModifier(node, shimast.KindAsyncKeyword)
}

func solidIsConditional(node *shimast.Node) bool {
  if node == nil {
    return false
  }
  if node.Kind == shimast.KindConditionalExpression {
    return true
  }
  if node.Kind == shimast.KindBinaryExpression {
    expr := node.AsBinaryExpression()
    return expr != nil && expr.OperatorToken != nil &&
      (expr.OperatorToken.Kind == shimast.KindAmpersandAmpersandToken || expr.OperatorToken.Kind == shimast.KindBarBarToken)
  }
  return false
}

func solidJSXOpeningTag(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  switch node.Kind {
  case shimast.KindJsxOpeningElement:
    open := node.AsJsxOpeningElement()
    if open != nil {
      return solidJSXNameText(open.TagName)
    }
  case shimast.KindJsxSelfClosingElement:
    open := node.AsJsxSelfClosingElement()
    if open != nil {
      return solidJSXNameText(open.TagName)
    }
  }
  return ""
}

func solidJSXNameText(node *shimast.Node) string {
  if node == nil {
    return ""
  }
  if name := identifierText(node); name != "" {
    return name
  }
  if node.Kind == shimast.KindPropertyAccessExpression {
    access := node.AsPropertyAccessExpression()
    left := solidJSXNameText(access.Expression)
    right := identifierText(access.Name())
    if left != "" && right != "" {
      return left + "." + right
    }
  }
  if node.Kind == shimast.KindJsxNamespacedName {
    ns := node.AsJsxNamespacedName()
    return identifierText(ns.Namespace) + ":" + identifierText(ns.Name())
  }
  return ""
}

func solidJSXAttrName(node *shimast.Node) string {
  attr := node.AsJsxAttribute()
  if attr == nil {
    return ""
  }
  return solidJSXNameText(attr.Name())
}

// solidEachProp visits the attributes of an element by name, and the properties
// of the object literals that it spreads.
func solidEachProp(opening *shimast.Node, visit func(name string, node *shimast.Node)) {
  for _, attribute := range opening.Attributes().Properties() {
    if attribute.Kind == shimast.KindJsxAttribute {
      visit(solidJSXAttrName(attribute), attribute)
      continue
    }
    if spread := stripParens(attribute.Expression()); spread != nil && spread.Kind == shimast.KindObjectLiteralExpression {
      for _, property := range spread.Properties() {
        if name, known := staticPropertyName(property.Name()); known {
          visit(name, property)
        }
      }
    }
  }
}

func solidOpeningHasAttr(opening *shimast.Node, name string) bool {
  found := false
  solidEachProp(opening, func(prop string, _ *shimast.Node) {
    found = found || prop == name
  })
  return found
}

func solidAttrOnDOM(attr *shimast.Node) bool {
  for cur := attr.Parent; cur != nil; cur = cur.Parent {
    if cur.Kind == shimast.KindJsxOpeningElement || cur.Kind == shimast.KindJsxSelfClosingElement {
      return solidIsDOMTag(solidJSXOpeningTag(cur))
    }
  }
  return false
}

func solidJSXAttrExpression(attrNode *shimast.Node) *shimast.Node {
  attr := attrNode.AsJsxAttribute()
  if attr == nil || attr.Initializer == nil {
    return nil
  }
  if attr.Initializer.Kind == shimast.KindJsxExpression {
    expr := attr.Initializer.AsJsxExpression()
    if expr != nil {
      return stripParens(expr.Expression)
    }
  }
  return stripParens(attr.Initializer)
}

// solidJSXAttrString returns the string a JSX attribute holds, written as a
// plain value or inside a container.
func solidJSXAttrString(attrNode *shimast.Node) string {
  return stringLiteralText(solidJSXAttrExpression(attrNode))
}

func solidCallPropertyName(call *shimast.CallExpression, name string) bool {
  if call == nil || call.Expression == nil || call.Expression.Kind != shimast.KindPropertyAccessExpression {
    return false
  }
  return identifierText(call.Expression.AsPropertyAccessExpression().Name()) == name
}

// solidJSXChildrenEmpty reports whether the children render nothing. JSX drops
// blank text that spans lines, and renders a space written on one line.
func solidJSXChildrenEmpty(file *shimast.SourceFile, children []*shimast.Node) bool {
  for _, child := range children {
    if child == nil {
      continue
    }
    if child.Kind != shimast.KindJsxText {
      return false
    }
    text := file.Text()[child.Pos():child.End()]
    if strings.Trim(text, " \t\r\n") != "" || !strings.ContainsAny(text, "\r\n") {
      return false
    }
  }
  return true
}

func solidNumericLiteralNonZero(node *shimast.Node) bool {
  if node == nil || node.Kind != shimast.KindNumericLiteral {
    return false
  }
  text := numericLiteralText(node)
  return text != "" && text != "0"
}

func solidLengthStyleName(name string) bool {
  switch strings.ToLower(name) {
  case "width", "height", "margin", "padding", "border-width", "font-size":
    return true
  }
  return false
}

func solidPreferredSource(name string) string {
  switch name {
  case "Portal", "render", "hydrate", "renderToString", "renderToStream", "isServer", "renderToStringAsync", "generateHydrationScript", "HydrationScript", "Dynamic":
    return "solid-js/web"
  case "createStore", "produce", "reconcile", "unwrap", "createMutable", "modifyMutable":
    return "solid-js/store"
  case "createSignal", "createEffect", "createMemo", "createResource", "onMount", "onCleanup", "onError", "untrack", "batch", "on", "createRoot", "getOwner", "runWithOwner", "mergeProps", "splitProps", "useTransition", "observable", "from", "mapArray", "indexArray", "createContext", "useContext", "children", "lazy", "createUniqueId", "createDeferred", "createRenderEffect", "createComputed", "createReaction", "createSelector", "DEV", "For", "Show", "Switch", "Match", "Index", "ErrorBoundary", "Suspense", "SuspenseList":
    return "solid-js"
  }
  return ""
}

func isSolidSource(source string) bool {
  return source == "solid-js" || source == "solid-js/web" || source == "solid-js/store"
}

func isSolidModuleSource(source string) bool {
  return source == "solid-js" || strings.HasPrefix(source, "solid-js/")
}

func solidIsDOMTag(name string) bool {
  if name == "" {
    return false
  }
  return name[0] >= 'a' && name[0] <= 'z'
}

func solidKnownNamespace(namespace string) bool {
  switch namespace {
  case "on", "oncapture", "use", "prop", "attr", "bool", "xmlns", "xlink":
    return true
  }
  return false
}

func init() {
  for _, name := range []string{
    "components-return-once",
    "event-handlers",
    "imports",
    "jsx-no-duplicate-props",
    "jsx-no-script-url",
    "jsx-no-undef",
    "no-array-handlers",
    "no-destructure",
    "no-innerhtml",
    "no-proxy-apis",
    "no-react-deps",
    "no-react-specific-props",
    "no-unknown-namespaces",
    "prefer-classlist",
    "prefer-for",
    "prefer-show",
    "reactivity",
    "self-closing-comp",
    "style-prop",
    "validate-jsx-nesting",
  } {
    Register(solidRule{name: name})
  }
}
