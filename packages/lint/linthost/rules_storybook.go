// Storybook CSF and interaction rules. These are AST-only ports of the
// public eslint-plugin-storybook rule surface that applies to TypeScript,
// TSX story files, and `.storybook/main.ts` addon configs.
package linthost

import (
  "encoding/json"
  "path/filepath"
  "regexp"
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
  publicrule "github.com/samchon/ttsc/packages/lint/rule"
  "github.com/samchon/ttsc/packages/ttsc/driver/packagemanifest"
)

type storybookAwaitInteractions struct{}

func (storybookAwaitInteractions) Name() string { return "storybook/await-interactions" }
func (storybookAwaitInteractions) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookAwaitInteractions) Check(ctx *Context, node *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(child *shimast.Node) {
    if method := storybookAwaitedMethodName(ctx, child); method != "" && !isPromiseHandled(ctx, child) {
      ctx.Report(child, "Interaction should be awaited: "+method+".")
    }
  })
}

type storybookContextInPlayFunction struct{}

func (storybookContextInPlayFunction) Name() string { return "storybook/context-in-play-function" }
func (storybookContextInPlayFunction) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookContextInPlayFunction) Check(ctx *Context, node *shimast.Node) {
  forEachFileNode(ctx, shimast.KindCallExpression, func(child *shimast.Node) {
    call := child.AsCallExpression()
    if call == nil || !storybookIsPlayCall(call.Expression) {
      return
    }
    // The context stays in reach inside a step, whose function has no parameter.
    for owner := nearestFunction(child); owner != nil; owner = nearestFunction(owner) {
      if contextName := storybookFunctionContextName(owner); contextName != "" && storybookCallPassesContext(call, contextName) {
        return
      }
    }
    ctx.Report(child, "Pass a context when invoking play function of another story.")
  })
}

type storybookCsfComponent struct{}

func (storybookCsfComponent) Name() string { return "storybook/csf-component" }
func (storybookCsfComponent) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookCsfComponent) Check(ctx *Context, node *shimast.Node) {
  meta := storybookDefaultMeta(ctx.File)
  if meta == nil || meta.Object == nil {
    return
  }
  if _, _, ok := storybookObjectProperty(meta.Object, "component"); !ok {
    ctx.Report(meta.Node, "Missing component property.")
  }
}

type storybookDefaultExports struct{}

func (storybookDefaultExports) Name() string { return "storybook/default-exports" }
func (storybookDefaultExports) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookDefaultExports) Check(ctx *Context, node *shimast.Node) {
  if storybookHasDefaultExport(ctx.File) || storybookHasStoriesOfImport(ctx.File) || storybookHasCsf4MetaCall(ctx.File) {
    return
  }
  ctx.Report(storybookFirstNonImportStatement(ctx.File, node), "The file should have a default export.")
}

type storybookHierarchySeparator struct{}

func (storybookHierarchySeparator) Name() string { return "storybook/hierarchy-separator" }

// DiagnosticTags leaves the obsolete separator untagged. The rule does not
// establish a Storybook version where it still performs hierarchy separation.
func (storybookHierarchySeparator) DiagnosticTags() []publicrule.DiagnosticTag {
  return nil
}
func (storybookHierarchySeparator) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookHierarchySeparator) Check(ctx *Context, node *shimast.Node) {
  meta := storybookDefaultMeta(ctx.File)
  if meta == nil || meta.Object == nil {
    return
  }
  prop, value, ok := storybookObjectProperty(meta.Object, "title")
  if !ok || !strings.Contains(storybookLiteralString(value), "|") {
    return
  }
  const message = "Deprecated hierarchy separator in title property."
  pos, end, located := storybookLiteralPipeRange(ctx.File, unwrapReferenceExpression(value))
  if !located {
    // The decoded title carries the separator, so the finding is real even when
    // the raw spelling that produced it cannot be bounded. Report the property
    // rather than dropping the diagnostic: a wider reported range is an
    // imprecision, a missing diagnostic is a rule that stopped working.
    ctx.Report(prop, message)
    return
  }
  ctx.ReportRange(pos, end, message)
}

// storybookLiteralPipeRange returns the raw source range of one `|` that the
// parser decoded from a title literal. The diagnostic covers the separator
// itself, not the title property around it.
//
// A pipe can be written directly or as an active `\\|`, `\\x7C`, `\\u007C`, or
// `\\u{7C}` escape. Every spelling below evaluates to the same separator, and
// reporting its complete raw escape keeps the editor range valid for each.
func storybookLiteralPipeRange(file *shimast.SourceFile, node *shimast.Node) (int, int, bool) {
  pos, end := tokenRange(file, node)
  if pos < 0 {
    return 0, 0, false
  }
  src := file.Text()
  for index := pos; index < end; {
    if src[index] == '|' {
      return index, index + 1, true
    }
    if src[index] != '\\' {
      index++
      continue
    }
    start := index
    for index < end && src[index] == '\\' {
      index++
    }
    if (index-start)%2 == 0 || index >= end {
      continue
    }
    active := index - 1
    switch src[index] {
    case '|':
      return active, index + 1, true
    case 'x':
      if index+2 < end && hexDigit(src[index+1])*16+hexDigit(src[index+2]) == int('|') {
        return active, index + 3, true
      }
    case 'u':
      if index+1 < end && src[index+1] == '{' {
        close := index + 2
        value := 0
        for close < end && hexDigit(src[close]) >= 0 {
          value = value*16 + hexDigit(src[close])
          close++
        }
        if close > index+2 && close < end && src[close] == '}' && value == int('|') {
          return active, close + 1, true
        }
      } else if index+4 < end &&
        hexDigit(src[index+1])*4096+hexDigit(src[index+2])*256+hexDigit(src[index+3])*16+hexDigit(src[index+4]) == int('|') {
        return active, index + 5, true
      }
    }
    index++
  }
  return 0, 0, false
}

type storybookMetaInlineProperties struct{}

func (storybookMetaInlineProperties) Name() string { return "storybook/meta-inline-properties" }
func (storybookMetaInlineProperties) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookMetaInlineProperties) Check(ctx *Context, node *shimast.Node) {
  meta := storybookDefaultMeta(ctx.File)
  if meta == nil || meta.Object == nil {
    return
  }
  for _, name := range []string{"title", "args"} {
    prop, value, ok := storybookObjectProperty(meta.Object, name)
    if ok && !storybookIsInlineMetaValue(value) {
      ctx.Report(prop, "Meta should only have inline properties: "+name+".")
    }
  }
}

type storybookMetaSatisfiesType struct{}

func (storybookMetaSatisfiesType) Name() string { return "storybook/meta-satisfies-type" }
func (storybookMetaSatisfiesType) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookMetaSatisfiesType) Check(ctx *Context, node *shimast.Node) {
  meta := storybookDefaultMeta(ctx.File)
  if meta == nil || meta.Object == nil || meta.Satisfies {
    return
  }
  ctx.Report(meta.Object, "CSF Meta should use `satisfies` for type safety.")
}

type storybookNoRedundantStoryName struct{}

func (storybookNoRedundantStoryName) Name() string { return "storybook/no-redundant-story-name" }

// DiagnosticTags leaves redundant-name findings untagged: a matching literal
// does not prove that assigning the property is free of observable effects.
func (storybookNoRedundantStoryName) DiagnosticTags() []publicrule.DiagnosticTag {
  return nil
}
func (storybookNoRedundantStoryName) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookNoRedundantStoryName) Check(ctx *Context, node *shimast.Node) {
  namedExports := map[string]bool{}
  for _, story := range storybookNamedExports(ctx.File) {
    namedExports[story.Name] = true
    object := unwrapReferenceExpression(story.Init)
    for _, propName := range []string{"name", "storyName"} {
      prop, value, ok := storybookObjectProperty(object, propName)
      if ok && storybookLiteralString(value) == storybookNameFromExport(story.Name) {
        pos, end, removable := storybookRemovablePropertyRange(ctx.File, prop)
        if removable {
          ctx.ReportRange(pos, end, "Named exports should not use a redundant story name annotation.")
        } else {
          ctx.Report(prop, "Named exports should not use a redundant story name annotation.")
        }
      }
    }
  }
  forEachFileNode(ctx, shimast.KindBinaryExpression, func(child *shimast.Node) {
    expr := child.AsBinaryExpression()
    if expr == nil || expr.OperatorToken == nil || expr.OperatorToken.Kind != shimast.KindEqualsToken {
      return
    }
    objectName, propName := storybookPropertyAccessParts(expr.Left)
    if namedExports[objectName] &&
      propName == "storyName" &&
      storybookLiteralString(expr.Right) == storybookNameFromExport(objectName) {
      if child.Parent == nil ||
        child.Parent.Kind != shimast.KindExpressionStatement ||
        child.Parent.Parent == nil ||
        child.Parent.Parent.Kind != shimast.KindSourceFile {
        return
      }
      // Restrict this finding to standalone top-level annotations: a nested
      // assignment contributes a value or can refer to a same-named shadow.
      // This syntactic restriction does not certify deletion safety.
      ctx.Report(child.Parent, "Named exports should not use a redundant story name annotation.")
    }
  })
}

// storybookRemovablePropertyRange returns the complete removable grain of an
// object property. A PropertyAssignment node stops before its trailing comma;
// when one is present, include it (and any trivia before it) so deleting
// exactly the reported range leaves valid object syntax.
//
// A comment between the property and its comma is therefore part of the range.
// Stopping at the comment would leave `{ /* note */, }`, which does not parse.
func storybookRemovablePropertyRange(file *shimast.SourceFile, property *shimast.Node) (int, int, bool) {
  pos, end := tokenRange(file, property)
  if pos < 0 {
    return 0, 0, false
  }
  source := file.Text()
  comma := shimscanner.SkipTrivia(source, end)
  if comma < len(source) && source[comma] == ',' {
    end = comma + 1
  }
  return pos, end, true
}

type storybookNoRendererPackages struct{}

func (storybookNoRendererPackages) Name() string { return "storybook/no-renderer-packages" }
func (storybookNoRendererPackages) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindImportDeclaration}
}
func (storybookNoRendererPackages) Check(ctx *Context, node *shimast.Node) {
  decl := node.AsImportDeclaration()
  if decl == nil {
    return
  }
  frameworks, ok := storybookRendererPackages[storybookLiteralString(decl.ModuleSpecifier)]
  if !ok || len(frameworks) == 0 {
    return
  }
  message := "Do not import Storybook renderer packages directly. Use a framework package instead: " +
    storybookDisjunction(frameworks) + "."
  pos, end, quoted := storybookQuotedTextRange(ctx.File, decl.ModuleSpecifier)
  if !quoted {
    ctx.Report(node, message)
    return
  }
  suggestions := make([]Suggestion, 0, len(frameworks))
  for _, framework := range frameworks {
    suggestions = append(suggestions, Suggestion{
      Title: "Import from `" + framework + "`.",
      Edits: []TextEdit{{Pos: pos, End: end, Text: framework}},
    })
  }
  ctx.ReportFixSuggestions(node, message, nil, suggestions...)
}

// storybookDisjunction renders a package list the way upstream's
// `Intl.ListFormat("en-US", {type: "disjunction"})` does: "a", "a or b",
// "a, b, or c".
func storybookDisjunction(items []string) string {
  quoted := make([]string, 0, len(items))
  for _, item := range items {
    quoted = append(quoted, "`"+item+"`")
  }
  switch len(quoted) {
  case 0:
    return ""
  case 1:
    return quoted[0]
  case 2:
    return quoted[0] + " or " + quoted[1]
  default:
    return strings.Join(quoted[:len(quoted)-1], ", ") + ", or " + quoted[len(quoted)-1]
  }
}

// storybookQuotedTextRange returns the byte range of the text inside a string
// literal's quotes, so a rewrite replaces the contents and leaves the
// surrounding quote characters exactly as the author wrote them. Reports false
// for anything that is not a plainly quoted literal, such as a
// parse-recovered node with no closing quote.
func storybookQuotedTextRange(file *shimast.SourceFile, node *shimast.Node) (int, int, bool) {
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

type storybookNoStoriesOf struct{}

func (storybookNoStoriesOf) Name() string { return "storybook/no-stories-of" }

// DiagnosticTags leaves storiesOf untagged. It was removed in Storybook 8;
// this import predicate does not establish an earlier working runtime version.
func (storybookNoStoriesOf) DiagnosticTags() []publicrule.DiagnosticTag {
  return nil
}
func (storybookNoStoriesOf) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindImportSpecifier}
}
func (storybookNoStoriesOf) Check(ctx *Context, node *shimast.Node) {
  spec := node.AsImportSpecifier()
  if spec != nil &&
    storybookImportSpecifierImportedName(spec) == "storiesOf" &&
    isStorybookStoriesOfModule(storybookImportSpecifierModule(node)) {
    reported := spec.Name()
    if spec.PropertyName != nil {
      reported = spec.PropertyName
    }
    ctx.Report(reported, "storiesOf is deprecated and should not be used.")
  }
}

type storybookNoTitlePropertyInMeta struct{}

func (storybookNoTitlePropertyInMeta) Name() string { return "storybook/no-title-property-in-meta" }

// DiagnosticTags leaves title findings untagged: rejecting explicit metadata
// under this lint policy does not prove its value or evaluation is removable.
func (storybookNoTitlePropertyInMeta) DiagnosticTags() []publicrule.DiagnosticTag {
  return nil
}
func (storybookNoTitlePropertyInMeta) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookNoTitlePropertyInMeta) Check(ctx *Context, node *shimast.Node) {
  meta := storybookDefaultMeta(ctx.File)
  if meta == nil || meta.Object == nil {
    return
  }
  if prop, _, ok := storybookObjectProperty(meta.Object, "title"); ok {
    pos, end, removable := storybookRemovablePropertyRange(ctx.File, prop)
    if removable {
      ctx.ReportRange(pos, end, "CSF3 does not need a title in meta.")
    } else {
      ctx.Report(prop, "CSF3 does not need a title in meta.")
    }
  }
}

type storybookNoUninstalledAddons struct{ optionsRule }

type storybookNoUninstalledAddonsOptions struct {
  PackageJSONLocation string   `json:"packageJsonLocation"`
  Ignore              []string `json:"ignore"`
}

func (storybookNoUninstalledAddons) Name() string { return "storybook/no-uninstalled-addons" }
func (storybookNoUninstalledAddons) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

var storybookNoUninstalledAddonsOptionsCache = newJSONOptionsCache[storybookNoUninstalledAddonsOptions](nil)

func (storybookNoUninstalledAddons) ValidateOptions(raw json.RawMessage) error {
  return storybookNoUninstalledAddonsOptionsCache.validate(raw)
}

type storybookInstalledPackagesCycleKey struct {
  dir      string
  explicit string
}

// ReadsExternalState marks this rule dynamic for per-file AST caching because
// it reads package.json from disk to determine installed Storybook addons.
func (storybookNoUninstalledAddons) ReadsExternalState() bool { return true }
func (storybookNoUninstalledAddons) Check(ctx *Context, node *shimast.Node) {
  addons := storybookAddonEntries(ctx)
  if len(addons) == 0 {
    return
  }
  opts, _ := storybookNoUninstalledAddonsOptionsCache.getForContext(ctx)
  if opts.PackageJSONLocation != "" && !filepath.IsAbs(opts.PackageJSONLocation) {
    // The host may run in another folder than the project.
    opts.PackageJSONLocation = filepath.Join(ctx.CurrentDirectory, opts.PackageJSONLocation)
  }
  key := storybookInstalledPackagesCycleKey{
    dir:      filepath.Dir(string(ctx.File.FileName())),
    explicit: opts.PackageJSONLocation,
  }
  inputs := ctx.unwatchedInputs()
  var installed map[string]struct{}
  if cached, ok := ctx.cycleValue(key); ok {
    installed = cached.(map[string]struct{})
  } else {
    installed = storybookInstalledPackages(inputs, ctx.File, opts.PackageJSONLocation)
    ctx.setCycleValue(key, installed)
  }
  if installed == nil {
    // No manifest was read, so nothing is known. An empty one lists no addon.
    return
  }
  ignore := map[string]struct{}{}
  for _, item := range opts.Ignore {
    ignore[item] = struct{}{}
  }
  for _, addon := range addons {
    normalized := storybookNormalizeAddonName(addon.Name)
    if normalized == "" || storybookIsLocalAddon(addon.Name) {
      continue
    }
    if _, ok := ignore[addon.Name]; ok {
      continue
    }
    if _, ok := installed[normalized]; !ok {
      ctx.Report(addon.Node, "Storybook addon "+addon.Name+" is not installed in package.json.")
    }
  }
}

type storybookPreferPascalCase struct{}

func (storybookPreferPascalCase) Name() string { return "storybook/prefer-pascal-case" }
func (storybookPreferPascalCase) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookPreferPascalCase) Check(ctx *Context, node *shimast.Node) {
  if storybookHasStoriesOfImport(ctx.File) {
    return
  }
  filters := storybookStoryFilters(storybookDefaultMeta(ctx.File))
  if filters.Unread {
    return
  }
  for _, story := range storybookNamedExports(ctx.File) {
    // Only a variable declares the name here that a report can ask to change.
    if story.Node.Parent.Kind != shimast.KindVariableDeclaration ||
      strings.HasPrefix(story.Name, "_") || !storybookIsStoryExport(story.Name, filters) {
      continue
    }
    if first := story.Name[0]; first < 'A' || first > 'Z' {
      ctx.Report(story.Node, "The story should use PascalCase notation: "+story.Name+".")
    }
  }
}

type storybookStoryExports struct{}

func (storybookStoryExports) Name() string { return "storybook/story-exports" }
func (storybookStoryExports) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookStoryExports) Check(ctx *Context, node *shimast.Node) {
  meta := storybookDefaultMeta(ctx.File)
  if meta == nil || storybookHasStoriesOfImport(ctx.File) || storybookExportsWholeModule(ctx.File) {
    return
  }
  filters := storybookStoryFilters(meta)
  if filters.Unread {
    return
  }
  for _, story := range storybookNamedExports(ctx.File) {
    if storybookIsStoryExport(story.Name, filters) {
      return
    }
  }
  ctx.Report(storybookFirstNonImportStatement(ctx.File, node), "The file should have at least one story export.")
}

type storybookUseStorybookExpect struct{}

func (storybookUseStorybookExpect) Name() string { return "storybook/use-storybook-expect" }
func (storybookUseStorybookExpect) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}
func (storybookUseStorybookExpect) Check(ctx *Context, node *shimast.Node) {
  if storybookHasNamedImport(ctx.File, "expect", "@storybook/test", "storybook/test", "@storybook/jest") {
    return
  }
  forEachFileNode(ctx, shimast.KindCallExpression, func(child *shimast.Node) {
    call := child.AsCallExpression()
    if call != nil && identifierText(call.Expression) == "expect" {
      ctx.Report(call.Expression, "Do not use global expect directly in the story. Import it from @storybook/test instead.")
    }
  })
}

type storybookUseStorybookTestingLibrary struct{}

func (storybookUseStorybookTestingLibrary) Name() string {
  return "storybook/use-storybook-testing-library"
}
func (storybookUseStorybookTestingLibrary) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindImportDeclaration}
}
func (storybookUseStorybookTestingLibrary) Check(ctx *Context, node *shimast.Node) {
  decl := node.AsImportDeclaration()
  if decl == nil {
    return
  }
  module := storybookLiteralString(decl.ModuleSpecifier)
  if strings.Contains(module, "@testing-library") {
    ctx.Report(node, "Do not use "+module+" directly in the story. Import from storybook/test instead.")
  }
}

type storybookMetaInfo struct {
  File      *shimast.SourceFile
  Node      *shimast.Node
  Object    *shimast.Node
  Satisfies bool
}

type storybookNamedExport struct {
  Name string
  Node *shimast.Node
  Init *shimast.Node
}

type storybookStoryFiltersInfo struct {
  // Include is nil when the meta does not name the stories.
  Include []storybookDescriptor
  Exclude []storybookDescriptor
  // Unread marks a filter whose value the syntax does not tell, so that no
  // export can be called a story or not.
  Unread bool
}

type storybookDescriptor struct {
  Text    string
  Pattern *regexp.Regexp
}

type storybookAddonEntry struct {
  Name string
  Node *shimast.Node
}

var storybookRendererPackages = map[string][]string{
  "@storybook/html":           {"@storybook/html-vite", "@storybook/html-webpack5"},
  "@storybook/preact":         {"@storybook/preact-vite", "@storybook/preact-webpack5"},
  "@storybook/react":          {"@storybook/nextjs", "@storybook/react-vite", "@storybook/react-webpack5"},
  "@storybook/server":         {"@storybook/server-webpack5"},
  "@storybook/svelte":         {"@storybook/svelte-vite", "@storybook/svelte-webpack5", "@storybook/sveltekit"},
  "@storybook/vue3":           {"@storybook/vue3-vite", "@storybook/vue3-webpack5"},
  "@storybook/web-components": {"@storybook/web-components-vite", "@storybook/web-components-webpack5"},
}

var storybookStoriesOfModules = []string{
  "@storybook/react",
  "@storybook/vue",
  "@storybook/vue3",
  "@storybook/angular",
  "@storybook/svelte",
  "@storybook/html",
  "@storybook/web-components",
}

func storybookDefaultMeta(file *shimast.SourceFile) *storybookMetaInfo {
  if file == nil || file.Statements == nil {
    return nil
  }
  variables := storybookTopLevelVariables(file)
  for _, stmt := range file.Statements.Nodes {
    if stmt == nil {
      continue
    }
    var exported *shimast.Node
    switch stmt.Kind {
    case shimast.KindExportAssignment:
      if assignment := stmt.AsExportAssignment(); !assignment.IsExportEquals {
        exported = assignment.Expression
      }
    case shimast.KindExportDeclaration:
      // With a module behind it, the name belongs to that module.
      if stmt.AsExportDeclaration().ModuleSpecifier == nil {
        exported = storybookDefaultSpecifier(stmt)
      }
    }
    object, satisfies := storybookMetaObjectExpression(exported)
    if object == nil {
      if name := identifierText(unwrapReferenceExpression(exported)); name != "" {
        held, heldSatisfies := storybookMetaObjectExpression(variables[name])
        object, satisfies = held, satisfies || heldSatisfies
      }
    }
    if object != nil {
      return &storybookMetaInfo{File: file, Node: stmt, Object: object, Satisfies: satisfies}
    }
    if hasModifier(stmt, shimast.KindExportKeyword) && hasModifier(stmt, shimast.KindDefaultKeyword) {
      if stmt.Kind == shimast.KindVariableStatement {
        if found := storybookDefaultMetaFromVariableStatement(file, stmt); found != nil {
          return found
        }
      }
    }
  }
  return nil
}

func storybookDefaultMetaFromVariableStatement(file *shimast.SourceFile, stmt *shimast.Node) *storybookMetaInfo {
  varStmt := stmt.AsVariableStatement()
  if varStmt == nil || varStmt.DeclarationList == nil {
    return nil
  }
  list := varStmt.DeclarationList.AsVariableDeclarationList()
  if list == nil || list.Declarations == nil || len(list.Declarations.Nodes) == 0 {
    return nil
  }
  decl := list.Declarations.Nodes[0].AsVariableDeclaration()
  if decl == nil {
    return nil
  }
  object, satisfies := storybookMetaObjectExpression(decl.Initializer)
  if object == nil {
    return nil
  }
  return &storybookMetaInfo{File: file, Node: stmt, Object: object, Satisfies: satisfies}
}

func storybookMetaObjectExpression(expr *shimast.Node) (*shimast.Node, bool) {
  satisfies := false
  for expr != nil {
    switch expr.Kind {
    case shimast.KindParenthesizedExpression:
      paren := expr.AsParenthesizedExpression()
      if paren == nil {
        return nil, satisfies
      }
      expr = paren.Expression
    case shimast.KindAsExpression:
      as := expr.AsAsExpression()
      if as == nil {
        return nil, satisfies
      }
      expr = as.Expression
    case shimast.KindSatisfiesExpression:
      sat := expr.AsSatisfiesExpression()
      if sat == nil {
        return nil, satisfies
      }
      satisfies = true
      expr = sat.Expression
    case shimast.KindTypeAssertionExpression:
      assertion := expr.AsTypeAssertion()
      if assertion == nil {
        return nil, satisfies
      }
      expr = assertion.Expression
    default:
      if expr.Kind == shimast.KindObjectLiteralExpression {
        return expr, satisfies
      }
      return nil, satisfies
    }
  }
  return nil, satisfies
}

func storybookHasDefaultExport(file *shimast.SourceFile) bool {
  if file == nil || file.Statements == nil {
    return false
  }
  for _, stmt := range file.Statements.Nodes {
    if stmt == nil {
      continue
    }
    if stmt.Kind == shimast.KindExportAssignment {
      assignment := stmt.AsExportAssignment()
      if assignment != nil && !assignment.IsExportEquals {
        return true
      }
    }
    if hasModifier(stmt, shimast.KindExportKeyword) && hasModifier(stmt, shimast.KindDefaultKeyword) {
      return true
    }
    if storybookDefaultSpecifier(stmt) != nil {
      return true
    }
  }
  return false
}

// storybookDefaultSpecifier returns the name that a statement such as
// `export { meta as default }` makes the default export, or nil.
func storybookDefaultSpecifier(stmt *shimast.Node) *shimast.Node {
  if stmt == nil || stmt.Kind != shimast.KindExportDeclaration {
    return nil
  }
  decl := stmt.AsExportDeclaration()
  if decl == nil || decl.ExportClause == nil || decl.ExportClause.Kind != shimast.KindNamedExports {
    return nil
  }
  for _, item := range decl.ExportClause.Elements() {
    spec := item.AsExportSpecifier()
    if moduleExportNameText(spec.Name()) != "default" {
      continue
    }
    if spec.PropertyName != nil {
      return spec.PropertyName
    }
    return spec.Name()
  }
  return nil
}

// storybookExportsWholeModule reports whether the file has an `export * from`,
// whose names only the other module tells.
func storybookExportsWholeModule(file *shimast.SourceFile) bool {
  return slices.ContainsFunc(file.Statements.Nodes, func(stmt *shimast.Node) bool {
    if stmt.Kind != shimast.KindExportDeclaration {
      return false
    }
    decl := stmt.AsExportDeclaration()
    return decl.ExportClause == nil && !decl.IsTypeOnly
  })
}

func storybookTopLevelVariables(file *shimast.SourceFile) map[string]*shimast.Node {
  variables := map[string]*shimast.Node{}
  if file == nil || file.Statements == nil {
    return variables
  }
  for _, stmt := range file.Statements.Nodes {
    if stmt == nil || stmt.Kind != shimast.KindVariableStatement {
      continue
    }
    varStmt := stmt.AsVariableStatement()
    if varStmt == nil || varStmt.DeclarationList == nil {
      continue
    }
    list := varStmt.DeclarationList.AsVariableDeclarationList()
    if list == nil || list.Declarations == nil {
      continue
    }
    for _, item := range list.Declarations.Nodes {
      decl := item.AsVariableDeclaration()
      if decl != nil {
        if name := identifierText(decl.Name()); name != "" {
          variables[name] = decl.Initializer
        }
      }
    }
  }
  return variables
}

func storybookObjectProperty(object *shimast.Node, name string) (*shimast.Node, *shimast.Node, bool) {
  if object == nil || object.Kind != shimast.KindObjectLiteralExpression {
    return nil, nil, false
  }
  obj := object.AsObjectLiteralExpression()
  if obj == nil || obj.Properties == nil {
    return nil, nil, false
  }
  for _, prop := range obj.Properties.Nodes {
    if prop == nil || prop.Kind != shimast.KindPropertyAssignment {
      continue
    }
    assignment := prop.AsPropertyAssignment()
    if assignment == nil || !namesKey(assignment.Name(), name) {
      continue
    }
    return prop, assignment.Initializer, true
  }
  for _, prop := range obj.Properties.Nodes {
    if prop == nil || prop.Kind != shimast.KindShorthandPropertyAssignment {
      continue
    }
    assignment := prop.AsShorthandPropertyAssignment()
    if assignment != nil && namesKey(assignment.Name(), name) {
      return prop, nil, true
    }
  }
  return nil, nil, false
}

func storybookLiteralString(node *shimast.Node) string {
  return stringLiteralText(unwrapReferenceExpression(node))
}

func storybookIsInlineMetaValue(node *shimast.Node) bool {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return false
  }
  switch node.Kind {
  case shimast.KindObjectLiteralExpression,
    shimast.KindArrayLiteralExpression,
    shimast.KindStringLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindNumericLiteral,
    shimast.KindTrueKeyword,
    shimast.KindFalseKeyword,
    shimast.KindNullKeyword:
    return true
  }
  return false
}

func storybookNamedExports(file *shimast.SourceFile) []storybookNamedExport {
  if file == nil || file.Statements == nil {
    return nil
  }
  exports := []storybookNamedExport{}
  for _, stmt := range file.Statements.Nodes {
    if stmt == nil {
      continue
    }
    switch stmt.Kind {
    case shimast.KindVariableStatement:
      if !hasModifier(stmt, shimast.KindExportKeyword) || hasModifier(stmt, shimast.KindDefaultKeyword) {
        continue
      }
      varStmt := stmt.AsVariableStatement()
      if varStmt == nil || varStmt.DeclarationList == nil {
        continue
      }
      list := varStmt.DeclarationList.AsVariableDeclarationList()
      if list == nil || list.Declarations == nil {
        continue
      }
      for _, item := range list.Declarations.Nodes {
        decl := item.AsVariableDeclaration()
        if decl == nil {
          continue
        }
        if name := identifierText(decl.Name()); name != "" {
          exports = append(exports, storybookNamedExport{Name: name, Node: decl.Name(), Init: decl.Initializer})
          continue
        }
        for _, name := range bindingIdentifierNodes(decl.Name()) {
          exports = append(exports, storybookNamedExport{Name: identifierText(name), Node: name})
        }
      }
    case shimast.KindFunctionDeclaration, shimast.KindClassDeclaration:
      if hasModifier(stmt, shimast.KindExportKeyword) && !hasModifier(stmt, shimast.KindDefaultKeyword) {
        if name := identifierText(stmt.Name()); name != "" {
          exports = append(exports, storybookNamedExport{Name: name, Node: stmt.Name()})
        }
      }
    case shimast.KindExportDeclaration:
      decl := stmt.AsExportDeclaration()
      if decl == nil || decl.IsTypeOnly || decl.ExportClause == nil {
        continue
      }
      if decl.ExportClause.Kind != shimast.KindNamedExports {
        // `export * as Name from "./other"` exports one name.
        if name := identifierText(decl.ExportClause.Name()); name != "" {
          exports = append(exports, storybookNamedExport{Name: name, Node: decl.ExportClause.Name()})
        }
        continue
      }
      named := decl.ExportClause.AsNamedExports()
      if named == nil || named.Elements == nil {
        continue
      }
      for _, item := range named.Elements.Nodes {
        spec := item.AsExportSpecifier()
        if spec == nil || spec.IsTypeOnly {
          continue
        }
        if name := identifierText(spec.Name()); name != "" && name != "default" {
          exports = append(exports, storybookNamedExport{Name: name, Node: spec.Name()})
        }
      }
    }
  }
  return exports
}

func storybookStoryFilters(meta *storybookMetaInfo) storybookStoryFiltersInfo {
  filters := storybookStoryFiltersInfo{}
  if meta == nil || meta.Object == nil {
    return filters
  }
  read := func(property string) []storybookDescriptor {
    _, value, ok := storybookObjectProperty(meta.Object, property)
    if !ok {
      return nil
    }
    descriptors, ok := storybookDescriptors(meta.File, value)
    filters.Unread = filters.Unread || !ok
    return descriptors
  }
  filters.Include = read("includeStories")
  filters.Exclude = read("excludeStories")
  return filters
}

// storybookDescriptors reads a story filter: one text or pattern, or a list of
// them. It returns false for a value written in another way.
func storybookDescriptors(file *shimast.SourceFile, node *shimast.Node) ([]storybookDescriptor, bool) {
  node = unwrapReferenceExpression(node)
  if node == nil {
    return nil, false
  }
  items := []*shimast.Node{node}
  if node.Kind == shimast.KindArrayLiteralExpression {
    items = node.AsArrayLiteralExpression().Elements.Nodes
  }
  descriptors := make([]storybookDescriptor, 0, len(items))
  for _, item := range items {
    item = unwrapReferenceExpression(item)
    if text := storybookLiteralString(item); text != "" {
      descriptors = append(descriptors, storybookDescriptor{Text: text})
      continue
    }
    if item.Kind != shimast.KindRegularExpressionLiteral {
      return nil, false
    }
    // The pattern stands in the source, so the cache of the configuration would
    // keep every version of it.
    source, ended := storybookRegexpPattern(nodeText(file, item))
    if !ended {
      return nil, false
    }
    pattern, err := regexp.Compile(source)
    if err != nil {
      return nil, false
    }
    descriptors = append(descriptors, storybookDescriptor{Pattern: pattern})
  }
  return descriptors, true
}

// storybookRegexpPattern spells a regular expression literal for Go. The other
// flags do not change which name matches. It returns false for one that has no
// end.
func storybookRegexpPattern(literal string) (string, bool) {
  last := strings.LastIndexByte(literal, '/')
  if last < 1 {
    // The author is still typing the expression.
    return "", false
  }
  pattern, flags := literal[1:last], ""
  for _, flag := range literal[last+1:] {
    switch flag {
    case 'i', 'm', 's':
      flags += string(flag)
    case 'y':
      // A sticky pattern starts to match at the first character only.
      pattern = `\A(?:` + pattern + `)`
    }
  }
  if flags == "" {
    return pattern, true
  }
  return "(?" + flags + ")" + pattern, true
}

func storybookIsStoryExport(name string, filters storybookStoryFiltersInfo) bool {
  if name == "" || name == "__namedExportsOrder" {
    return false
  }
  if filters.Include != nil && !storybookDescriptorsMatch(filters.Include, name) {
    return false
  }
  if len(filters.Exclude) > 0 && storybookDescriptorsMatch(filters.Exclude, name) {
    return false
  }
  return true
}

func storybookDescriptorsMatch(descriptors []storybookDescriptor, name string) bool {
  for _, descriptor := range descriptors {
    if descriptor.Text != "" && descriptor.Text == name {
      return true
    }
    if descriptor.Pattern != nil && descriptor.Pattern.MatchString(name) {
      return true
    }
  }
  return false
}

func storybookHasStoriesOfImport(file *shimast.SourceFile) bool {
  return storybookHasNamedImport(file, "storiesOf", storybookStoriesOfModules...)
}

func isStorybookStoriesOfModule(module string) bool {
  for _, candidate := range storybookStoriesOfModules {
    if module == candidate {
      return true
    }
  }
  return false
}

func storybookImportSpecifierModule(node *shimast.Node) string {
  for current := node; current != nil; current = current.Parent {
    if current.Kind != shimast.KindImportDeclaration {
      continue
    }
    decl := current.AsImportDeclaration()
    if decl == nil {
      return ""
    }
    return storybookLiteralString(decl.ModuleSpecifier)
  }
  return ""
}

func storybookHasNamedImport(file *shimast.SourceFile, name string, modules ...string) bool {
  wantedModules := map[string]struct{}{}
  for _, module := range modules {
    wantedModules[module] = struct{}{}
  }
  if file == nil || file.Statements == nil {
    return false
  }
  for _, stmt := range file.Statements.Nodes {
    if stmt == nil || stmt.Kind != shimast.KindImportDeclaration {
      continue
    }
    decl := stmt.AsImportDeclaration()
    if decl == nil {
      continue
    }
    if _, ok := wantedModules[storybookLiteralString(decl.ModuleSpecifier)]; !ok {
      continue
    }
    if storybookImportHasSpecifier(decl, name) {
      return true
    }
  }
  return false
}

func storybookImportHasSpecifier(decl *shimast.ImportDeclaration, name string) bool {
  if decl == nil || decl.ImportClause == nil {
    return false
  }
  clause := decl.ImportClause.AsImportClause()
  if clause == nil || clause.NamedBindings == nil || clause.NamedBindings.Kind != shimast.KindNamedImports {
    return false
  }
  named := clause.NamedBindings.AsNamedImports()
  if named == nil || named.Elements == nil {
    return false
  }
  for _, item := range named.Elements.Nodes {
    spec := item.AsImportSpecifier()
    if spec != nil && storybookImportSpecifierImportedName(spec) == name {
      return true
    }
  }
  return false
}

func storybookImportSpecifierImportedName(spec *shimast.ImportSpecifier) string {
  if spec == nil {
    return ""
  }
  if spec.PropertyName != nil {
    return moduleExportNameText(spec.PropertyName)
  }
  return identifierText(spec.Name())
}

func storybookHasCsf4MetaCall(file *shimast.SourceFile) bool {
  if file == nil || file.Statements == nil {
    return false
  }
  for _, stmt := range file.Statements.Nodes {
    found := false
    walkDescendants(stmt, func(node *shimast.Node) {
      if found || node == nil || node.Kind != shimast.KindCallExpression {
        return
      }
      call := node.AsCallExpression()
      if call == nil {
        return
      }
      _, prop := storybookPropertyAccessParts(call.Expression)
      found = prop == "meta"
    })
    if found {
      return true
    }
  }
  return false
}

func storybookFirstNonImportStatement(file *shimast.SourceFile, fallback *shimast.Node) *shimast.Node {
  if file == nil || file.Statements == nil {
    return fallback
  }
  for _, stmt := range file.Statements.Nodes {
    if stmt != nil && stmt.Kind != shimast.KindImportDeclaration {
      return stmt
    }
  }
  if len(file.Statements.Nodes) > 0 && file.Statements.Nodes[0] != nil {
    return file.Statements.Nodes[0]
  }
  return fallback
}

func storybookPropertyAccessParts(node *shimast.Node) (string, string) {
  node = stripParens(node)
  if node == nil || node.Kind != shimast.KindPropertyAccessExpression {
    return "", ""
  }
  access := node.AsPropertyAccessExpression()
  if access == nil {
    return "", ""
  }
  return identifierText(access.Expression), identifierText(access.Name())
}

func storybookIsPlayCall(node *shimast.Node) bool {
  _, prop := storybookPropertyAccessParts(unwrapReferenceExpression(node))
  return prop == "play"
}

// storybookFunctionContextName returns the variable that holds the story context
// a function takes as its first parameter, or "" without one.
func storybookFunctionContextName(fn *shimast.Node) string {
  params := fn.Parameters()
  if len(params) == 0 {
    return ""
  }
  return storybookContextNameFromBinding(params[0].Name())
}

func storybookContextNameFromBinding(node *shimast.Node) string {
  if name := identifierText(node); name != "" {
    return name
  }
  if node == nil || node.Kind != shimast.KindObjectBindingPattern {
    return ""
  }
  for _, element := range node.AsBindingPattern().Elements.Nodes {
    binding := element.AsBindingElement()
    property := binding.PropertyName
    if property == nil {
      property = binding.Name()
    }
    if binding.DotDotDotToken != nil || namesKey(property, "context") {
      return identifierText(binding.Name())
    }
  }
  return ""
}

func storybookCallPassesContext(call *shimast.CallExpression, contextName string) bool {
  if call == nil || call.Arguments == nil || len(call.Arguments.Nodes) == 0 {
    return false
  }
  first := stripParens(call.Arguments.Nodes[0])
  if identifierText(first) == contextName {
    return true
  }
  if first == nil || first.Kind != shimast.KindObjectLiteralExpression {
    return false
  }
  obj := first.AsObjectLiteralExpression()
  if obj == nil || obj.Properties == nil {
    return false
  }
  for _, prop := range obj.Properties.Nodes {
    if prop != nil && prop.Kind == shimast.KindSpreadAssignment {
      spread := prop.AsSpreadAssignment()
      if spread != nil && identifierText(spread.Expression) == contextName {
        return true
      }
    }
  }
  return false
}

func storybookAwaitedMethodName(ctx *Context, call *shimast.Node) string {
  callee := unwrapReferenceExpression(call.Expression())
  if name := identifierText(callee); storybookShouldAwaitName(name) {
    return name
  }
  if object, prop := storybookPropertyAccessParts(callee); object == "userEvent" && prop == "setup" {
    // It returns the object whose methods return the promises.
    return ""
  } else if storybookShouldAwaitName(object) {
    return object
  } else if storybookShouldAwaitName(prop) {
    return prop
  }
  if matchedExpectCall(ctx, callee, isJestExpectCallNode) != nil {
    _, matcher, _ := callChainStep(callee)
    return matcher
  }
  return ""
}

func storybookShouldAwaitName(name string) bool {
  if strings.HasPrefix(name, "findBy") {
    return true
  }
  switch name {
  case "waitFor", "waitForElementToBeRemoved", "wait", "waitForElement", "waitForDomChange", "userEvent", "play":
    return true
  }
  return false
}

// storybookNameSteps are the replacements by which Storybook splits the name of
// an export into words, in its order.
// https://github.com/storybookjs/storybook/blob/next/code/core/src/csf/toStartCaseStr.ts
var storybookNameSteps = []struct {
  pattern     *regexp.Regexp
  replacement string
}{
  {regexp.MustCompile(`[_.-]`), " "},
  {regexp.MustCompile(`([^\n])([A-Z])([a-z])`), "${1} ${2}${3}"},
  {regexp.MustCompile(`([a-z])([A-Z])`), "${1} ${2}"},
  {regexp.MustCompile(`([A-Za-z])([0-9])`), "${1} ${2}"},
  {regexp.MustCompile(`([0-9])([A-Za-z])`), "${1} ${2}"},
}

var storybookWordStart = regexp.MustCompile(`(?:^|\s)[a-z]`)

// storybookNameFromExport returns the name that Storybook shows for a story
// without one: `someName1234` is `Some Name 1234`, `HTMLPage` is `HTML Page` and
// `$Foo` is `$ Foo`.
func storybookNameFromExport(name string) string {
  for _, step := range storybookNameSteps {
    name = step.pattern.ReplaceAllString(name, step.replacement)
  }
  name = storybookWordStart.ReplaceAllStringFunc(name, strings.ToUpper)
  return strings.Join(strings.Fields(name), " ")
}

func storybookAddonEntries(ctx *Context) []storybookAddonEntry {
  if ctx.File == nil {
    return nil
  }
  entries := []storybookAddonEntry{}
  forEachFileNode(ctx, shimast.KindPropertyAssignment, func(node *shimast.Node) {
    prop := node.AsPropertyAssignment()
    if prop == nil || !namesKey(prop.Name(), "addons") {
      return
    }
    entries = append(entries, storybookAddonEntriesFromArray(prop.Initializer)...)
  })
  for _, story := range storybookNamedExports(ctx.File) {
    if story.Name == "addons" {
      entries = append(entries, storybookAddonEntriesFromArray(story.Init)...)
    }
  }
  return entries
}

func storybookAddonEntriesFromArray(node *shimast.Node) []storybookAddonEntry {
  node = unwrapReferenceExpression(node)
  if node == nil || node.Kind != shimast.KindArrayLiteralExpression {
    return nil
  }
  arr := node.AsArrayLiteralExpression()
  if arr == nil || arr.Elements == nil {
    return nil
  }
  entries := []storybookAddonEntry{}
  for _, item := range arr.Elements.Nodes {
    if name := storybookLiteralString(item); name != "" {
      entries = append(entries, storybookAddonEntry{Name: name, Node: item})
      continue
    }
    _, value, ok := storybookObjectProperty(unwrapReferenceExpression(item), "name")
    if ok {
      if name := storybookLiteralString(value); name != "" {
        entries = append(entries, storybookAddonEntry{Name: name, Node: value})
      }
    }
  }
  return entries
}

// storybookInstalledPackages names the dependencies of the manifest at explicit,
// or of the nearest one above the file. Every read goes through inputs, so a
// stored check is refused after the manifest changed (samchon/ttsc#2981).
func storybookInstalledPackages(inputs ruleInputs, file *shimast.SourceFile, explicit string) map[string]struct{} {
  location := explicit
  if location == "" {
    location = storybookFindPackageJSON(inputs, file)
  }
  if location == "" {
    return nil
  }
  data, err := inputs.ReadFile(location)
  if err != nil {
    return nil
  }
  var pkg struct {
    Dependencies    map[string]json.RawMessage `json:"dependencies"`
    DevDependencies map[string]json.RawMessage `json:"devDependencies"`
  }
  if err := packagemanifest.Unmarshal(data, &pkg); err != nil {
    return nil
  }
  installed := map[string]struct{}{}
  for name := range pkg.Dependencies {
    installed[name] = struct{}{}
  }
  for name := range pkg.DevDependencies {
    installed[name] = struct{}{}
  }
  return installed
}

// storybookFindPackageJSON returns the nearest package.json above the file. Each
// nearer folder without one is part of the answer too.
func storybookFindPackageJSON(inputs ruleInputs, file *shimast.SourceFile) string {
  if file == nil {
    return ""
  }
  dir := filepath.Dir(string(file.FileName()))
  for {
    candidate := filepath.Join(dir, "package.json")
    if _, err := inputs.Stat(candidate); err == nil {
      return candidate
    }
    parent := filepath.Dir(dir)
    if parent == dir {
      return ""
    }
    dir = parent
  }
}

func storybookNormalizeAddonName(name string) string {
  name = strings.TrimSuffix(name, ".mjs")
  name = strings.TrimSuffix(name, ".cjs")
  name = strings.TrimSuffix(name, ".js")
  name = strings.TrimSuffix(name, "/register")
  name = strings.TrimSuffix(name, "/preset")
  return name
}

func storybookIsLocalAddon(name string) bool {
  if strings.HasPrefix(name, ".") || strings.HasPrefix(name, "/") || strings.HasPrefix(name, "\\") {
    return true
  }
  return len(name) >= 2 && name[1] == ':' && ((name[0] >= 'A' && name[0] <= 'Z') || (name[0] >= 'a' && name[0] <= 'z'))
}

func init() {
  Register(storybookAwaitInteractions{})
  Register(storybookContextInPlayFunction{})
  Register(storybookCsfComponent{})
  Register(storybookDefaultExports{})
  Register(storybookHierarchySeparator{})
  Register(storybookMetaInlineProperties{})
  Register(storybookMetaSatisfiesType{})
  Register(storybookNoRedundantStoryName{})
  Register(storybookNoRendererPackages{})
  Register(storybookNoStoriesOf{})
  Register(storybookNoTitlePropertyInMeta{})
  Register(storybookNoUninstalledAddons{})
  Register(storybookPreferPascalCase{})
  Register(storybookStoryExports{})
  Register(storybookUseStorybookExpect{})
  Register(storybookUseStorybookTestingLibrary{})
}
