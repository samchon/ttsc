package linthost

import (
  "encoding/json"
  "sort"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// formatSortExportsOptions mirrors `ITtscLintFormatSortExports`, plus the
// top-level `endOfLine` the config layer threads in so a rebuilt re-export run
// joins declarations with the file's line ending.
type formatSortExportsOptions struct {
  Order         []string `json:"order"`
  CaseSensitive bool     `json:"caseSensitive"`
  ExportedFirst *bool    `json:"exportedFirst"`
  EndOfLine     *string  `json:"endOfLine"`
}

// formatSortExports orders a module's exports in every module-like statement
// list: the source file and each `namespace` or `declare module` body,
// recursively. It owns three decisions:
//
//  1. Re-export runs. Each run of consecutive `export … from` declarations is
//     grouped by the `order` option (the `sortImports.order` grammar, with
//     `<TYPES>` matching `export type` re-exports) and sorted by module
//     specifier. Star re-export binding resolution is order independent, and
//     enabling sortExports also opts in to changes in their dependency
//     evaluation order.
//  2. Export specifiers. Every `export { … }` list is sorted by exported name,
//     value specifiers before inline `type` specifiers.
//  3. Exported first. In each run of movable declarations, exported units move
//     above module-local ones while each side keeps its source order. A
//     declaration must be movable in isolation (see movableDeclaration),
//     and the partition preserves the order of runtime initializations.
//
// Statements move as statementSpan ranges, so attached comments travel with
// their statement and detached comments split runs. A run replacement includes
// any edits inside its moved statements, including nested namespace changes.
type formatSortExports struct{ optionsRule }

func (formatSortExports) Name() string { return "format/sort-exports" }

func (formatSortExports) IsFormat() bool { return true }
func (formatSortExports) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (formatSortExports) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil || ctx.File.Statements == nil {
    return
  }
  opts := loadSortExportsOptions(ctx)
  sorter := exportSorter{file: ctx.File, src: ctx.File.Text(), opts: opts}
  fixes, _ := sorter.visitList(authoredNodes(ctx.File.Statements.Nodes), true, ctx.File.IsDeclarationFile)
  for _, fix := range fixes {
    ctx.ReportRangeFix(fix.Pos, fix.End, fix.message, fix.TextEdit)
  }
}

// resolvedSortExportsOptions is the normalized option snapshot of one Check.
type resolvedSortExportsOptions struct {
  groups        []sortImportsGroup
  caseSensitive bool
  exportedFirst bool
  eol           string
}

var formatSortExportsOptionsCache = newRuleOptionsCache(func(rawPayload json.RawMessage) (resolvedSortExportsOptions, error) {
  var raw formatSortExportsOptions
  if len(rawPayload) > 0 {
    if err := json.Unmarshal(rawPayload, &raw); err != nil {
      return resolvedSortExportsOptions{}, err
    }
  }
  order := raw.Order
  if len(order) == 0 {
    order = defaultImportOrder
  }
  eol := "\n"
  if raw.EndOfLine != nil && *raw.EndOfLine == "crlf" {
    eol = "\r\n"
  }
  groups, err := parseImportOrder(order)
  if err != nil {
    return resolvedSortExportsOptions{}, err
  }
  return resolvedSortExportsOptions{
    groups:        groups,
    caseSensitive: raw.CaseSensitive,
    exportedFirst: raw.ExportedFirst == nil || *raw.ExportedFirst,
    eol:           eol,
  }, nil
})

func (formatSortExports) ValidateOptions(raw json.RawMessage) error {
  return formatSortExportsOptionsCache.validate(raw)
}

func loadSortExportsOptions(ctx *Context) resolvedSortExportsOptions {
  opts, _ := formatSortExportsOptionsCache.getForContext(ctx)
  return opts
}

// exportSorter carries one Check's file state through the recursive walk.
type exportSorter struct {
  file *shimast.SourceFile
  src  string
  opts resolvedSortExportsOptions
}

// exportSortFix holds a source edit and its diagnostic message.
type exportSortFix struct {
  TextEdit
  message string
}

// visitList prepares the edits inside individual statements before sorting
// their runs. It returns disjoint source-ordered edits and reports whether a
// namespace with this list can be erased as a type-only namespace.
func (s exportSorter) visitList(stmts []*shimast.Node, fileScope, ambient bool) ([]exportSortFix, bool) {
  if len(stmts) == 0 {
    return nil, true
  }
  spans := computeStatementSpans(s.src, stmts, fileScope)
  fixes := make([][]exportSortFix, len(stmts))
  typeOnly := true
  erasedNamespaces := make([]bool, len(stmts))
  for i, stmt := range stmts {
    if stmt == nil {
      typeOnly = false
      continue
    }
    switch stmt.Kind {
    case shimast.KindInterfaceDeclaration, shimast.KindTypeAliasDeclaration:
    case shimast.KindExportDeclaration:
      typeOnly = false
      if edit, ok := s.exportSpecifierSortEdit(stmt); ok {
        fixes[i] = []exportSortFix{{edit, "Named export specifiers must be sorted alphabetically."}}
      }
    case shimast.KindModuleDeclaration:
      if block, inner := moduleBlockOf(stmt); block != nil {
        fixes[i], erasedNamespaces[i] = s.visitList(block.Statements.Nodes, false, ambient || inner)
      }
      typeOnly = typeOnly && erasedNamespaces[i]
    default:
      typeOnly = false
    }
  }
  s.sortReExportRuns(stmts, spans, fixes)
  if s.opts.exportedFirst {
    s.sortExportedFirst(stmts, spans, fixes, erasedNamespaces, fileScope, ambient)
  }
  var result []exportSortFix
  for _, statementFixes := range fixes {
    result = append(result, statementFixes...)
  }
  return result, typeOnly
}

// writeEditedSpan copies a span with the source-ordered edits within it.
func (s exportSorter) writeEditedSpan(b *strings.Builder, start, end int, fixes [][]exportSortFix) {
  for _, statementFixes := range fixes {
    for _, fix := range statementFixes {
      b.WriteString(s.src[start:fix.Pos])
      b.WriteString(fix.Text)
      start = fix.End
    }
  }
  b.WriteString(s.src[start:end])
}

// replaceExportRunFix replaces the edits inside a run with its composed edit.
func replaceExportRunFix(fixes [][]exportSortFix, first, last int, fix exportSortFix) {
  clear(fixes[first : last+1])
  fixes[first] = []exportSortFix{fix}
}

// moduleBlockOf returns the statement block of a module declaration, following
// a dotted name (`namespace A.B {}`) to its innermost body, and whether any
// declaration on that chain is `declare`.
func moduleBlockOf(stmt *shimast.Node) (*shimast.ModuleBlock, bool) {
  ambient := false
  for stmt != nil && stmt.Kind == shimast.KindModuleDeclaration {
    if stmt.ModifierFlags()&shimast.ModifierFlagsAmbient != 0 {
      ambient = true
    }
    body := stmt.Body()
    if body == nil {
      return nil, ambient
    }
    if body.Kind == shimast.KindModuleBlock {
      block := body.AsModuleBlock()
      if block == nil || block.Statements == nil {
        return nil, ambient
      }
      return block, ambient
    }
    stmt = body
  }
  return nil, ambient
}

// reExportEntry is one re-export declaration of a run, ready to sort.
type reExportEntry struct {
  index int
  group int
  key   string
}

// sortReExportRuns rebuilds each out-of-order run of `export … from`
// declarations, including any named specifier edits inside the run.
func (s exportSorter) sortReExportRuns(stmts []*shimast.Node, spans []statementSpan, fixes [][]exportSortFix) {
  isReExport := func(i int) bool {
    stmt := stmts[i]
    if stmt == nil || stmt.Kind != shimast.KindExportDeclaration {
      return false
    }
    decl := stmt.AsExportDeclaration()
    return decl != nil && decl.ModuleSpecifier != nil && decl.ModuleSpecifier.Kind == shimast.KindStringLiteral
  }
  for _, run := range statementRuns(spans, isReExport) {
    if len(run) < 2 {
      continue
    }
    entries := make([]reExportEntry, len(run))
    for k, index := range run {
      decl := stmts[index].AsExportDeclaration()
      specifier := stringLiteralText(decl.ModuleSpecifier)
      entries[k] = reExportEntry{
        index: index,
        group: matchGroup(s.opts.groups, specifier, decl.IsTypeOnly),
        key:   foldCase(specifier, s.opts.caseSensitive),
      }
    }
    sort.SliceStable(entries, func(i, j int) bool {
      if entries[i].group != entries[j].group {
        return entries[i].group < entries[j].group
      }
      return entries[i].key < entries[j].key
    })
    first, final := run[0], run[len(run)-1]
    start, end := spans[first].start, spans[final].end
    last := entries[len(entries)-1].index
    if last != final && !canReplaceStatementTail(s.src, stmts[last], spans[last], end) {
      continue
    }
    indent := statementIndent(s.file, start)
    join := s.opts.eol + indent
    separator := s.opts.eol + join
    changed := false
    var b strings.Builder
    for k, entry := range entries {
      if k > 0 {
        gap := join
        if entry.group != entries[k-1].group && separatorBetween(s.opts.groups, entries[k-1].group, entry.group) {
          gap = separator
        }
        changed = changed || s.src[spans[run[k-1]].end:spans[run[k]].start] != gap
        b.WriteString(gap)
      }
      changed = changed || entry.index != run[k]
      span := spans[entry.index]
      s.writeEditedSpan(&b, span.start, span.end, fixes[entry.index:entry.index+1])
    }
    if changed {
      replaceExportRunFix(fixes, first, final, exportSortFix{
        TextEdit{Pos: start, End: end, Text: b.String()},
        "Re-exports must be sorted into canonical groups.",
      })
    }
  }
}

// exportSpecifierSortEdit sorts the `{ … }` list of one export declaration
// by exported name: the alias of `export { a as b }`, or the string value of
// an arbitrary module namespace name.
func (s exportSorter) exportSpecifierSortEdit(stmt *shimast.Node) (TextEdit, bool) {
  decl := stmt.AsExportDeclaration()
  if decl == nil || decl.ExportClause == nil || decl.ExportClause.Kind != shimast.KindNamedExports {
    return TextEdit{}, false
  }
  named := decl.ExportClause.AsNamedExports()
  if named == nil || named.Elements == nil {
    return TextEdit{}, false
  }
  return sortedSpecifierListEdit(
    s.src,
    decl.ExportClause,
    named.Elements.Nodes,
    s.opts.caseSensitive,
    func(spec *shimast.Node) (string, bool, bool) {
      es := spec.AsExportSpecifier()
      if es == nil || es.Name() == nil {
        return "", false, false
      }
      name := moduleExportNameText(es.Name())
      return name, es.IsTypeOnly, name != "" || es.Name().Kind == shimast.KindStringLiteral
    },
  )
}

// declarationUnit is a group of adjacent statements that move together: one
// declaration, a function's overload signatures with its implementation, or
// adjacent same-name declarations that merge.
type declarationUnit struct {
  first, last int // indices into the statement list
  names       []string
  exported    bool
  movable     bool
  initializes bool
}

// sortExportedFirst partitions each run of movable declarations so exported
// units precede local ones, keeping source order on both sides.
func (s exportSorter) sortExportedFirst(stmts []*shimast.Node, spans []statementSpan, fixes [][]exportSortFix, erasedNamespaces []bool, fileScope, ambient bool) {
  units := buildDeclarationUnits(stmts, spans, erasedNamespaces, fileScope, ambient)
  for start := 0; start < len(units); {
    if !units[start].movable {
      start++
      continue
    }
    end := start + 1
    for end < len(units) && units[end].movable && !spans[units[end].first].detachedBefore {
      end++
    }
    s.sortDeclarationRun(stmts, spans, fixes, units[start:end])
    start = end
  }
}

// sortDeclarationRun stably partitions a movable run and preserves the gaps
// between units by position.
func (s exportSorter) sortDeclarationRun(stmts []*shimast.Node, spans []statementSpan, fixes [][]exportSortFix, units []declarationUnit) {
  exported, sawLocal, needsSort := 0, false, false
  sawLocalInitializer := false
  for _, unit := range units {
    if unit.exported {
      if sawLocalInitializer && unit.initializes {
        return
      }
      exported++
      needsSort = needsSort || sawLocal
    } else {
      sawLocal = true
      sawLocalInitializer = sawLocalInitializer || unit.initializes
    }
  }
  if !needsSort || repeatsNameAcrossUnits(units) {
    return
  }
  ordered := make([]declarationUnit, len(units))
  nextExport, nextLocal := 0, exported
  for _, unit := range units {
    if unit.exported {
      ordered[nextExport] = unit
      nextExport++
    } else {
      ordered[nextLocal] = unit
      nextLocal++
    }
  }
  first, last := units[0].first, units[len(units)-1].last
  start, end := spans[first].start, spans[last].end
  newLast := ordered[len(ordered)-1].last
  if newLast != last && !canReplaceStatementTail(s.src, stmts[newLast], spans[newLast], end) {
    return
  }
  indent := statementIndent(s.file, start)
  var b strings.Builder
  for k, unit := range ordered {
    if k > 0 {
      gap := s.src[spans[units[k-1].last].end:spans[units[k].first].start]
      if lineBreaks(gap) == 0 {
        gap = s.opts.eol + indent
      }
      b.WriteString(gap)
    }
    s.writeEditedSpan(&b, spans[unit.first].start, spans[unit.last].end, fixes[unit.first:unit.last+1])
  }
  replaceExportRunFix(fixes, first, last, exportSortFix{
    TextEdit{Pos: start, End: end, Text: b.String()},
    "Exported declarations must precede module-local declarations.",
  })
}

// buildDeclarationUnits groups adjacent same-name declarations before any
// movement decisions. A runtime declaration or a detached comment inside a
// unit pins the whole unit, including its type-only namespace declarations.
func buildDeclarationUnits(stmts []*shimast.Node, spans []statementSpan, erasedNamespaces []bool, fileScope, ambient bool) []declarationUnit {
  localExports := localExportNames(stmts)
  units := make([]declarationUnit, 0, len(stmts))
  owner := make(map[string]int)
  for index, stmt := range stmts {
    names := declarationNames(stmt)
    exported := stmt != nil && stmt.ModifierFlags()&shimast.ModifierFlagsExport != 0
    movable := !spans[index].pinned && movableDeclaration(stmt, ambient || erasedNamespaces[index])
    joinsPrevious := false
    for _, name := range names {
      exported = exported || localExports[name]
      if previous, ok := owner[name]; ok && previous == len(units)-1 {
        joinsPrevious = true
      }
    }
    initializes := movable && !ambient && initializesDeclaration(stmt, fileScope)
    if joinsPrevious {
      unit := &units[len(units)-1]
      unit.last = index
      unit.exported = unit.exported || exported
      unit.movable = unit.movable && movable && !spans[index].detachedBefore
      unit.names = append(unit.names, names...)
      unit.initializes = unit.initializes || initializes
    } else {
      units = append(units, declarationUnit{
        first: index, last: index, names: names, exported: exported,
        movable: movable, initializes: initializes,
      })
    }
    for _, name := range names {
      owner[name] = len(units) - 1
    }
  }
  return units
}

// initializesDeclaration reports runtime work for an otherwise movable
// declaration. A const initializes its binding, and a namespace's exported
// function also emits a property assignment where the declaration occurs.
// Namespace members and CommonJS exports can invoke setters that read another
// binding, so these steps keep their relative order even for pure initializers.
func initializesDeclaration(stmt *shimast.Node, fileScope bool) bool {
  flags := stmt.ModifierFlags()
  if flags&shimast.ModifierFlagsAmbient != 0 {
    return false
  }
  return stmt.Kind == shimast.KindVariableStatement ||
    (!fileScope && stmt.Kind == shimast.KindFunctionDeclaration &&
      flags&shimast.ModifierFlagsExport != 0 && stmt.Body() != nil)
}

// repeatsNameAcrossUnits reports a name declared in two separate units of one
// run. Merged declarations depend on their relative order (later interface
// overloads come first; a namespace must follow its class, function, or
// enum), and the partition could reorder them, so such a run stays as is.
func repeatsNameAcrossUnits(units []declarationUnit) bool {
  owner := map[string]int{}
  for k, unit := range units {
    for _, name := range unit.names {
      if previous, ok := owner[name]; ok && previous != k {
        return true
      }
      owner[name] = k
    }
  }
  return false
}

// localExportNames collects the local names a statement list exports without
// a modifier: `export { a, b as c }` (no `from`), `export default a`, and
// `export = a`.
func localExportNames(stmts []*shimast.Node) map[string]bool {
  names := map[string]bool{}
  for _, stmt := range stmts {
    if stmt == nil {
      continue
    }
    switch stmt.Kind {
    case shimast.KindExportDeclaration:
      decl := stmt.AsExportDeclaration()
      if decl == nil || decl.ModuleSpecifier != nil || decl.ExportClause == nil ||
        decl.ExportClause.Kind != shimast.KindNamedExports {
        continue
      }
      named := decl.ExportClause.AsNamedExports()
      if named == nil || named.Elements == nil {
        continue
      }
      for _, element := range named.Elements.Nodes {
        spec := element.AsExportSpecifier()
        if spec == nil {
          continue
        }
        local := spec.PropertyName
        if local == nil {
          local = spec.Name()
        }
        if name := identifierText(local); name != "" {
          names[name] = true
        }
      }
    case shimast.KindExportAssignment:
      assignment := stmt.AsExportAssignment()
      if assignment == nil {
        continue
      }
      if name := identifierText(stripParens(assignment.Expression)); name != "" {
        names[name] = true
      }
    }
  }
  return names
}

// declarationNames returns the names a declaration binds. String
// module names are quoted so `declare module "x"` never collides with an
// identifier `x`; an anonymous default export binds no name.
func declarationNames(stmt *shimast.Node) []string {
  if stmt == nil {
    return nil
  }
  switch stmt.Kind {
  case shimast.KindVariableStatement:
    names := []string{}
    for _, declaration := range variableDeclarations(stmt) {
      for _, binding := range bindingIdentifierNodes(declaration.Name()) {
        names = append(names, identifierText(binding))
      }
    }
    return names
  case shimast.KindModuleDeclaration:
    name := stmt.Name()
    if name != nil && name.Kind == shimast.KindStringLiteral {
      return []string{"\"" + stringLiteralText(name) + "\""}
    }
  case shimast.KindInterfaceDeclaration, shimast.KindTypeAliasDeclaration,
    shimast.KindFunctionDeclaration, shimast.KindClassDeclaration,
    shimast.KindEnumDeclaration, shimast.KindImportEqualsDeclaration:
  default:
    return nil
  }
  if name := identifierText(stmt.Name()); name != "" {
    return []string{name}
  }
  return nil
}

// variableDeclarations returns the declarators of a variable statement.
func variableDeclarations(stmt *shimast.Node) []*shimast.Node {
  vs := stmt.AsVariableStatement()
  if vs == nil || vs.DeclarationList == nil {
    return nil
  }
  list := vs.DeclarationList.AsVariableDeclarationList()
  if list == nil || list.Declarations == nil {
    return nil
  }
  return list.Declarations.Nodes
}

// movableDeclaration reports whether moving a statement within a run of
// movable statements cannot change program behavior: it runs no code at
// definition time, so no sibling can observe it before or after its new
// position. Interfaces and type aliases are erased; function declarations are
// hoisted; ambient declarations emit nothing. A `const` with a function or
// literal initializer only creates a value. Runtime namespaces, classes and
// enums stay in place. The caller marks type-only namespace bodies as erased.
func movableDeclaration(stmt *shimast.Node, ambient bool) bool {
  if stmt == nil {
    return false
  }
  declared := ambient || stmt.ModifierFlags()&shimast.ModifierFlagsAmbient != 0
  switch stmt.Kind {
  case shimast.KindInterfaceDeclaration, shimast.KindTypeAliasDeclaration, shimast.KindFunctionDeclaration:
    return true
  case shimast.KindClassDeclaration, shimast.KindEnumDeclaration, shimast.KindModuleDeclaration:
    return declared
  case shimast.KindVariableStatement:
    return declared || pureConstStatement(stmt)
  }
  return false
}

// pureConstStatement reports a `const` statement with one identifier binding
// whose initializer creates a value without evaluating anything else.
func pureConstStatement(stmt *shimast.Node) bool {
  vs := stmt.AsVariableStatement()
  if vs == nil || vs.DeclarationList == nil ||
    vs.DeclarationList.Flags&shimast.NodeFlagsBlockScoped != shimast.NodeFlagsConst {
    return false
  }
  declarations := variableDeclarations(stmt)
  if len(declarations) != 1 {
    return false
  }
  declaration := declarations[0].AsVariableDeclaration()
  if declaration == nil || identifierText(declaration.Name()) == "" {
    return false
  }
  return pureInitializer(declaration.Initializer)
}

// pureInitializer reports a function, arrow function, or literal, possibly
// wrapped in parentheses or an `as`/`satisfies` type operator. A function
// body runs only when called; a literal reads no binding.
func pureInitializer(node *shimast.Node) bool {
  for node != nil {
    switch node.Kind {
    case shimast.KindParenthesizedExpression:
      node = node.AsParenthesizedExpression().Expression
    case shimast.KindAsExpression:
      node = node.AsAsExpression().Expression
    case shimast.KindSatisfiesExpression:
      node = node.AsSatisfiesExpression().Expression
    case shimast.KindArrowFunction, shimast.KindFunctionExpression,
      shimast.KindStringLiteral, shimast.KindNoSubstitutionTemplateLiteral,
      shimast.KindNumericLiteral, shimast.KindBigIntLiteral,
      shimast.KindRegularExpressionLiteral,
      shimast.KindTrueKeyword, shimast.KindFalseKeyword, shimast.KindNullKeyword:
      return true
    case shimast.KindPrefixUnaryExpression:
      unary := node.AsPrefixUnaryExpression()
      if unary.Operator != shimast.KindMinusToken && unary.Operator != shimast.KindPlusToken {
        return false
      }
      operand := unary.Operand
      return operand != nil && (operand.Kind == shimast.KindNumericLiteral ||
        (operand.Kind == shimast.KindBigIntLiteral && unary.Operator == shimast.KindMinusToken))
    default:
      return false
    }
  }
  return false
}

func init() {
  Register(formatSortExports{})
}
