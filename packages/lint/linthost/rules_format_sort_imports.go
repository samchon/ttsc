package linthost

import (
  "encoding/json"
  "fmt"
  "regexp"
  "sort"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// Group-order placeholders accepted inside the `order` option. A single
// declarative array expresses group order, blank-line separation, and special
// groups all by position.
const (
  // builtinModulesPlaceholder buckets Node built-in modules (`fs`,
  // `node:path`, `fs/promises`, ...).
  builtinModulesPlaceholder = "<BUILTIN_MODULES>"
  // thirdPartyModulesPlaceholder absorbs any specifier that matched no
  // earlier explicit group.
  thirdPartyModulesPlaceholder = "<THIRD_PARTY_MODULES>"
  // typesPlaceholderPrefix marks the group of `import type` declarations.
  // A regex may follow (`<TYPES>^[.]`) to scope the group to matching
  // specifiers.
  typesPlaceholderPrefix = "<TYPES>"
  // separatorPlaceholder ("") emits one blank line at its position.
  separatorPlaceholder = ""
)

// formatSortImportsOptions mirrors `ITtscLintFormatSortImports`, plus the
// top-level `endOfLine` the config layer threads in so the rebuilt block
// joins declarations with the file's line ending.
type formatSortImportsOptions struct {
  Order                    []string `json:"order"`
  CaseSensitive            bool     `json:"caseSensitive"`
  CombineTypeAndValue      bool     `json:"combineTypeAndValue"`
  UnsafeSortRuntimeImports bool     `json:"unsafeSortRuntimeImports"`
  EndOfLine                *string  `json:"endOfLine"`
}

// defaultImportOrder is used when the user supplies no `order`: Node built-ins,
// then the third-party catch-all, then relative imports. No `""` entries, so
// the default emits no blank lines between groups (blank lines are opt-in by
// position).
var defaultImportOrder = []string{
  builtinModulesPlaceholder,
  thirdPartyModulesPlaceholder,
  `^[.]`,
}

// formatSortImports safely sorts named specifiers and erased type-only import
// blocks. Runtime-bearing declarations retain source order unless the user
// explicitly enables `unsafeSortRuntimeImports`. Erased type-only declarations
// can be grouped, alphabetized, and merged without that permission. When unsafe
// mode and `combineTypeAndValue`
// are both on, a type-only import may fold into a value import of the same
// module. Groups are user-configurable via the `order` option; when omitted,
// the rule falls back to defaultImportOrder.
//
// Within each group, declarations are sorted by their module-specifier text
// (raw lexicographic order, or lowercased unless `caseSensitive: true`). Named
// specifiers are sorted when their intervening trivia contains no comments.
//
// Comment policy: the leading import block is split into runs at detached
// comments (see statementSpan), and each run is sorted on its own. Comments
// attached to an import move with it; a comment followed by a blank line stays
// in place between runs; the file header above the first import stays put.
// Every import other than `import type` can evaluate a module, including
// default, namespace, and named binding imports, so declaration-level
// rewriting is disabled for those runs by default.
type formatSortImports struct{ optionsRule }

func (formatSortImports) Name() string   { return "format/sort-imports" }
func (formatSortImports) IsFormat() bool { return true }
func (formatSortImports) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindSourceFile}
}

func (formatSortImports) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil {
    return
  }
  opts := loadSortImportsOptions(ctx)
  src := ctx.File.Text()
  statements := ctx.File.Statements
  if statements == nil {
    return
  }
  imports := collectLeadingImports(authoredNodes(statements.Nodes))
  spans := computeStatementSpans(src, imports, true)
  rewritten := make([]bool, len(imports))
  for _, run := range statementRuns(spans, func(int) bool { return true }) {
    if len(run) < 2 {
      continue
    }
    decls := make([]*shimast.Node, len(run))
    runSpans := make([]statementSpan, len(run))
    for k, index := range run {
      decls[k] = imports[index]
      runSpans[k] = spans[index]
    }
    // Run-level rewriting covers only erased type-only imports unless the
    // caller explicitly accepts runtime reordering. Binding imports execute
    // their dependencies just like bare imports, so preserving only
    // `import "./polyfill"` is insufficient.
    if !opts.unsafeSortRuntimeImports && importsHaveRuntimeEvaluation(decls) {
      continue
    }
    replaceStart := runSpans[0].start
    replaceEnd := runSpans[len(runSpans)-1].end
    if next := shimscanner.SkipTrivia(src, replaceEnd); next < len(src) &&
      lineBreaks(src[replaceEnd:next]) == 0 {
      // On the same line, any candidate tail must have a semicolon and
      // leave the next token outside its comments.
      safeTail := true
      for i, decl := range decls {
        if runSpans[i].end != decl.End() || !strings.HasSuffix(src[:decl.End()], ";") {
          safeTail = false
          break
        }
      }
      if !safeTail {
        continue
      }
    }
    rebuilt := buildSortedImportBlock(ctx.File, decls, runSpans, opts)
    if rebuilt == src[replaceStart:replaceEnd] {
      continue
    }
    ctx.ReportRangeFix(
      replaceStart,
      replaceEnd,
      "Imports must be sorted into canonical groups.",
      TextEdit{Pos: replaceStart, End: replaceEnd, Text: rebuilt},
    )
    // The rebuilt run re-emits each declaration's original text, so its
    // specifier sort lands on the next fix pass rather than as an
    // overlapping edit.
    for _, index := range run {
      rewritten[index] = true
    }
  }
  for i, decl := range imports {
    if !rewritten[i] {
      reportNamedSpecifierSort(ctx, decl, opts.caseSensitive)
    }
  }
}

// resolvedSortImportsOptions is the normalized snapshot the rule uses
// during one Check call. All option defaults are applied here so the
// rest of the rule code does not branch on nil-ness.
type resolvedSortImportsOptions struct {
  groups                   []sortImportsGroup
  caseSensitive            bool
  combineTypeAndValue      bool
  unsafeSortRuntimeImports bool
  // eol is the newline joined between rebuilt declarations: `"\n"` by
  // default, `"\r\n"` under endOfLine:"crlf". Verbatim declaration text is
  // preserved as-is; only the synthesized inter-declaration joins use it.
  eol string
}

// sortImportsGroup is one resolved entry of the `order` array. A separator
// entry ("") is not a real group; it is folded into the following group's
// sepBefore flag during parsing and never appears in the resolved list.
type sortImportsGroup struct {
  raw        string
  pattern    *regexp.Regexp // nil for placeholder groups without a regex
  thirdParty bool
  builtin    bool
  typesOnly  bool // <TYPES> group: matches `import type` declarations
  sepBefore  bool // a "" preceded this group in the `order` array
}

var formatSortImportsOptionsCache = newRuleOptionsCache(func(rawPayload json.RawMessage) (resolvedSortImportsOptions, error) {
  var raw formatSortImportsOptions
  if len(rawPayload) > 0 {
    if err := json.Unmarshal(rawPayload, &raw); err != nil {
      return resolvedSortImportsOptions{}, err
    }
  }
  order := raw.Order
  if len(order) == 0 {
    order = defaultImportOrder
  }
  groups, err := parseImportOrder(order)
  if err != nil {
    return resolvedSortImportsOptions{}, err
  }
  eol := "\n"
  if raw.EndOfLine != nil && *raw.EndOfLine == "crlf" {
    eol = "\r\n"
  }
  return resolvedSortImportsOptions{
    groups:                   groups,
    caseSensitive:            raw.CaseSensitive,
    combineTypeAndValue:      raw.CombineTypeAndValue,
    unsafeSortRuntimeImports: raw.UnsafeSortRuntimeImports,
    eol:                      eol,
  }, nil
})

func (formatSortImports) ValidateOptions(raw json.RawMessage) error {
  return formatSortImportsOptionsCache.validate(raw)
}

func loadSortImportsOptions(ctx *Context) resolvedSortImportsOptions {
  opts, _ := formatSortImportsOptionsCache.getForContext(ctx)
  return opts
}

// parseImportOrder turns the raw `order` array into resolved groups. "" entries
// fold into the next group's sepBefore flag. A third-party catch-all is
// injected at the front when the user omitted one so unmatched specifiers
// always land in a real group rather than after every explicit one. An entry that
// is no regular expression is an error.
func parseImportOrder(order []string) ([]sortImportsGroup, error) {
  groups := make([]sortImportsGroup, 0, len(order))
  pendingSep := false
  for _, pat := range order {
    if pat == separatorPlaceholder {
      pendingSep = true
      continue
    }
    group, err := compileImportOrderGroup(pat)
    if err != nil {
      return nil, fmt.Errorf("the \"order\" entry %q must be a valid Go regular expression (RE2): %w", pat, err)
    }
    group.sepBefore = pendingSep
    pendingSep = false
    groups = append(groups, group)
  }
  if !hasThirdPartyGroup(groups) {
    groups = append([]sortImportsGroup{{raw: thirdPartyModulesPlaceholder, thirdParty: true}}, groups...)
  }
  return groups, nil
}

// compileImportOrderGroup resolves one non-separator `order` entry into a
// group.
func compileImportOrderGroup(pat string) (sortImportsGroup, error) {
  switch {
  case pat == builtinModulesPlaceholder:
    return sortImportsGroup{raw: pat, builtin: true}, nil
  case pat == thirdPartyModulesPlaceholder:
    return sortImportsGroup{raw: pat, thirdParty: true}, nil
  case strings.HasPrefix(pat, typesPlaceholderPrefix):
    rest := strings.TrimPrefix(pat, typesPlaceholderPrefix)
    group := sortImportsGroup{raw: pat, typesOnly: true}
    if rest == "" {
      return group, nil
    }
    compiled, err := regexp.Compile(rest)
    group.pattern = compiled
    return group, err
  default:
    compiled, err := regexp.Compile(pat)
    return sortImportsGroup{raw: pat, pattern: compiled}, err
  }
}

// hasThirdPartyGroup reports whether at least one group in the list is the
// third-party catchall. Used to decide whether a sentinel needs to be appended.
func hasThirdPartyGroup(groups []sortImportsGroup) bool {
  for _, g := range groups {
    if g.thirdParty {
      return true
    }
  }
  return false
}

// matchGroup returns the index of the first group that claims a declaration
// with the given specifier and type-only flag. Groups are checked in order, so
// a `<TYPES>` group placed ahead of a regex group claims type-only imports
// first; the third-party catchall absorbs anything left over.
func matchGroup(groups []sortImportsGroup, specifier string, typeOnly bool) int {
  thirdPartyIdx := -1
  for i, g := range groups {
    switch {
    case g.thirdParty:
      if thirdPartyIdx < 0 {
        thirdPartyIdx = i
      }
    case g.builtin:
      if isBuiltinModule(specifier) {
        return i
      }
    case g.typesOnly:
      if typeOnly && (g.pattern == nil || g.pattern.MatchString(specifier)) {
        return i
      }
    case g.pattern != nil && g.pattern.MatchString(specifier):
      return i
    }
  }
  return thirdPartyIdx
}

// nodeBuiltinModules contains the exact Node.js built-in identifiers available
// without the node: prefix. Subpaths are distinct modules, not arbitrary
// descendants of a built-in basename. Prefix-only modules are handled separately.
var nodeBuiltinModules = map[string]struct{}{
  "_http_agent": {}, "_http_client": {}, "_http_common": {},
  "_http_incoming": {}, "_http_outgoing": {}, "_http_server": {},
  "_stream_duplex": {}, "_stream_passthrough": {}, "_stream_readable": {},
  "_stream_transform": {}, "_stream_wrap": {}, "_stream_writable": {},
  "_tls_common": {}, "_tls_wrap": {},
  "assert": {}, "async_hooks": {}, "buffer": {}, "child_process": {},
  "assert/strict": {},
  "cluster":       {}, "console": {}, "constants": {}, "crypto": {},
  "dgram": {}, "diagnostics_channel": {}, "dns": {}, "domain": {},
  "dns/promises": {}, "events": {}, "fs": {}, "fs/promises": {},
  "http": {}, "http2": {}, "https": {},
  "inspector": {}, "module": {}, "net": {}, "os": {}, "path": {},
  "inspector/promises": {}, "path/posix": {}, "path/win32": {},
  "perf_hooks": {}, "process": {}, "punycode": {}, "querystring": {},
  "readline": {}, "repl": {}, "stream": {}, "string_decoder": {},
  "readline/promises": {}, "stream/consumers": {}, "stream/promises": {},
  "stream/web": {}, "sys": {}, "timers": {}, "timers/promises": {},
  "tls": {}, "trace_events": {},
  "tty": {}, "url": {}, "util": {}, "v8": {}, "vm": {}, "wasi": {},
  "util/types": {}, "worker_threads": {}, "zlib": {},
}

// isBuiltinModule reports whether the specifier names a Node.js built-in
// module. `node:fs`, `fs`, and `fs/promises` all qualify.
func isBuiltinModule(specifier string) bool {
  switch specifier {
  case "node:sea", "node:sqlite", "node:test", "node:test/reporters":
    return true
  }
  name := strings.TrimPrefix(specifier, "node:")
  _, ok := nodeBuiltinModules[name]
  return ok
}

// specifierListHasCommentTrivia returns true when the source around and
// between specifiers contains any byte that is not whitespace,
// comma, or whitespace-equivalent. A `/* x */` or `// x` inside the
// list anchors the rule into a no-op, sorting would re-emit the
// specifier texts joined with `", "` and silently drop the comment.
func specifierListHasCommentTrivia(src string, braces *shimast.Node, specifiers []*shimast.Node) bool {
  open := shimscanner.SkipTrivia(src, braces.Pos())
  close := braces.End() - 1
  if open >= close || close >= len(src) || src[open] != '{' || src[close] != '}' {
    return true
  }
  previous := open + 1
  for _, specifier := range specifiers {
    if specifier == nil {
      return true
    }
    start := shimscanner.SkipTrivia(src, specifier.Pos())
    if start < previous || specifier.End() < start || specifier.End() > close ||
      !isSpecifierGap(src[previous:start]) {
      return true
    }
    previous = specifier.End()
  }
  return !isSpecifierGap(src[previous:close])
}

func isSpecifierGap(text string) bool {
  return strings.Trim(text, " \t\r\n,") == ""
}

// importsHaveRuntimeEvaluation reports whether a contiguous block contains an
// import that survives as a module dependency. Bare, default, namespace,
// named, and deferred imports can all trigger top-level evaluation; only a
// clause explicitly marked `type` is erased. Unexpected AST shapes are treated
// as runtime-bearing so a parser change cannot silently weaken the guard.
func importsHaveRuntimeEvaluation(imports []*shimast.Node) bool {
  for _, decl := range imports {
    if decl == nil {
      return true
    }
    imp := decl.AsImportDeclaration()
    if imp == nil || imp.ImportClause == nil {
      return true
    }
    clause := imp.ImportClause.AsImportClause()
    if clause == nil || clause.PhaseModifier != shimast.KindTypeKeyword {
      return true
    }
  }
  return false
}

// collectLeadingImports walks the file's statement list and returns the
// contiguous run of ImportDeclaration nodes at its head. Stops at the
// first non-import statement because moving an import across an
// expression statement could change runtime evaluation order. An import with a
// modifier, which only the checker rejects, ends the run too: a merged
// declaration has no place for it.
func collectLeadingImports(stmts []*shimast.Node) []*shimast.Node {
  out := make([]*shimast.Node, 0)
  for _, stmt := range stmts {
    if stmt == nil || stmt.Kind != shimast.KindImportDeclaration || stmt.Modifiers() != nil {
      break
    }
    out = append(out, stmt)
  }
  return out
}

// siSpec is one named import specifier captured for merge/sort: its local
// name drives the sort key, its source text is re-emitted verbatim, and the
// type-only flag of the owning declaration drives `combineTypeAndValue`
// promotion.
type siSpec struct {
  sortKey string
  // imported is the name the module exports, which an alias hides.
  imported         string
  text             string
  fromTypeOnlyDecl bool
  // inlineType is the specifier's own AST `type` modifier (`import { type Foo }`),
  // distinct from fromTypeOnlyDecl (the whole `import type { … }` declaration).
  // It classifies a specifier without re-parsing its text, so a binding literally
  // named `type` (`import { type as bar }` -> name `type`, alias `bar`, NOT a type
  // specifier) is not mistaken for a type modifier by a `"type "` string prefix.
  inlineType bool
}

// siDecl is the parsed shape of one import declaration used by the block
// rebuilder. Declarations with a namespace binding are not mergeable and are
// re-emitted from their original text.
type siDecl struct {
  specifier   string
  specRaw     string
  typeOnly    bool
  defaultName string
  named       []siSpec
  namespace   bool
  // verbatim marks a declaration that no other may join: one with comments or
  // attributes, which the merge rebuilder cannot reconstruct, and `import "m"`.
  // The compiler always emits that one, while a clause is dropped when nothing
  // reads its names as values, so a joined clause could stop the module running.
  verbatim bool
  // spanText is the declaration's statementSpan text, its original text plus
  // attached comments. Unmerged entries re-emit it so comments move with
  // their declaration.
  spanText  string
  semicolon bool
}

// siEntry is a (possibly merged) import declaration ready to be grouped,
// sorted, and emitted.
type siEntry struct {
  group     int
  specifier string
  sortKey   string
  typeOnly  bool
  text      string
}

// buildSortedImportBlock returns the canonical group/sort/merge representation
// of one run of contiguous import declarations; spans[i] is the span of
// imports[i].
func buildSortedImportBlock(file *shimast.SourceFile, imports []*shimast.Node, spans []statementSpan, opts resolvedSortImportsOptions) string {
  src := file.Text()
  decls := make([]siDecl, 0, len(imports))
  for i, decl := range imports {
    d := parseImportDecl(src, decl)
    d.spanText = src[spans[i].start:spans[i].end]
    if spans[i].start != spans[i].tokenStart || spans[i].end != decl.End() || spans[i].headerComment {
      d.verbatim = true
    }
    decls = append(decls, d)
  }
  entries := mergeImportDecls(decls, opts)
  for i := range entries {
    entries[i].group = matchGroup(opts.groups, entries[i].specifier, entries[i].typeOnly)
    entries[i].sortKey = foldCase(entries[i].specifier, opts.caseSensitive)
  }
  sort.SliceStable(entries, func(i, j int) bool {
    if entries[i].group != entries[j].group {
      return entries[i].group < entries[j].group
    }
    return entries[i].sortKey < entries[j].sortKey
  })

  var b strings.Builder
  indent := statementIndent(file, spans[0].start)
  prevGroup := entries[0].group
  for i, e := range entries {
    if i > 0 {
      if e.group != prevGroup && separatorBetween(opts.groups, prevGroup, e.group) {
        // A blank line between groups is two line endings.
        b.WriteString(opts.eol)
        b.WriteString(opts.eol)
      } else {
        b.WriteString(opts.eol)
      }
      b.WriteString(indent)
    }
    b.WriteString(e.text)
    prevGroup = e.group
  }
  return b.String()
}

// separatorBetween reports whether a blank line should sit between two
// consecutive (in sorted output) groups. Groups skipped because they had no
// imports still contribute their sepBefore flag, so `[A, "", B]` with an empty
// A and B that both fall through to a later group collapses to one blank line.
func separatorBetween(groups []sortImportsGroup, prev, curr int) bool {
  for k := prev + 1; k <= curr && k < len(groups); k++ {
    if groups[k].sepBefore {
      return true
    }
  }
  return false
}

// parseImportDecl captures the merge-relevant shape of one import declaration.
func parseImportDecl(src string, decl *shimast.Node) siDecl {
  out := siDecl{
    specifier: moduleSpecifierText(decl),
    specRaw:   moduleSpecifierRaw(src, decl),
    semicolon: strings.HasSuffix(importStatementText(src, decl), ";"),
  }
  imp := decl.AsImportDeclaration()
  if imp == nil {
    return out
  }
  // A comment anywhere in the rebuilt import prefix (`import [type] [D] [, { … }]
  // from `) would be lost when renderMergedDecl reconstructs the statement
  // field-by-field. Flag it so mergeKey keeps the declaration unmergeable and
  // its original text is preserved. This runs BEFORE the no-named-bindings /
  // namespace early returns so a default-only import (`import a /* c */ from
  // "m"`) is flagged too; it depends only on decl.Pos() and the module
  // specifier, not on the named bindings. The prefix holds no module-path
  // string, so a `//` or `/*` there is unambiguously a comment (a leading
  // comment before `import` is excluded: SkipTrivia advances to `import`).
  if imp.ModuleSpecifier != nil {
    pStart := shimscanner.SkipTrivia(src, decl.Pos())
    pEnd := shimscanner.SkipTrivia(src, imp.ModuleSpecifier.Pos())
    if pStart >= 0 && pEnd <= len(src) && pStart < pEnd {
      if span := src[pStart:pEnd]; strings.Contains(span, "//") || strings.Contains(span, "/*") {
        out.verbatim = true
      }
    }
    // Also the module-specifier -> `;` tail (`from "m" /* keep */;`): a block
    // comment there is interior to the declaration but outside its attached
    // span comments, so the merge rebuilder would drop it. The span starts
    // after the module string, so a `//` in the path is not a comment.
    if tStart, tEnd := imp.ModuleSpecifier.End(), decl.End(); tStart >= 0 && tEnd <= len(src) && tStart < tEnd {
      if span := src[tStart:tEnd]; strings.Contains(span, "//") || strings.Contains(span, "/*") {
        out.verbatim = true
      }
    }
  }
  // An import-attributes clause (`with { type: "json" }` / `assert { … }`) is not
  // reconstructed by renderMergedDecl, so merging would silently drop those
  // bytes. Flag the declaration unmergeable (its original text is then re-emitted
  // verbatim), mirroring the print-width import printer, which bails to verbatim
  // on `imp.Attributes != nil` for the same reason.
  if imp.Attributes != nil {
    out.verbatim = true
  }
  if imp.ImportClause == nil {
    out.verbatim = true
    return out
  }
  clause := imp.ImportClause.AsImportClause()
  if clause == nil {
    return out
  }
  out.typeOnly = clause.PhaseModifier == shimast.KindTypeKeyword
  out.defaultName = identifierText(clause.Name())
  if clause.NamedBindings == nil {
    return out
  }
  if clause.NamedBindings.Kind == shimast.KindNamespaceImport {
    out.namespace = true
    return out
  }
  if clause.NamedBindings.Kind != shimast.KindNamedImports {
    return out
  }
  named := clause.NamedBindings.AsNamedImports()
  if named == nil || named.Elements == nil {
    return out
  }
  for _, spec := range named.Elements.Nodes {
    s := spec.AsImportSpecifier()
    if s == nil {
      continue
    }
    start := shimscanner.SkipTrivia(src, spec.Pos())
    imported := s.PropertyName
    if imported == nil {
      imported = s.Name()
    }
    out.named = append(out.named, siSpec{
      sortKey:          identifierText(s.Name()),
      imported:         moduleExportNameText(imported),
      text:             src[start:spec.End()],
      fromTypeOnlyDecl: out.typeOnly,
      inlineType:       s.IsTypeOnly,
    })
  }
  return out
}

// mergeImportDecls collapses declarations of the same module into one entry.
// Same-module value imports always merge; same-module type-only imports always
// merge; a value import and a type-only import of the same module merge only
// when `combineTypeAndValue` is set. Namespace imports and merge conflicts fall
// back to one entry per original declaration.
func mergeImportDecls(decls []siDecl, opts resolvedSortImportsOptions) []siEntry {
  order := make([]string, 0, len(decls))
  buckets := make(map[string][]siDecl)
  for _, d := range decls {
    key := mergeKey(d, opts.combineTypeAndValue)
    if _, seen := buckets[key]; !seen {
      order = append(order, key)
    }
    buckets[key] = append(buckets[key], d)
  }
  entries := make([]siEntry, 0, len(decls))
  for _, key := range order {
    entries = append(entries, mergeBucket(buckets[key], opts)...)
  }
  return entries
}

// mergeKey groups eligible declarations by module. Namespace imports and
// verbatim declarations are isolated by their source text.
func mergeKey(d siDecl, combine bool) string {
  if d.namespace {
    return "\x00ns\x00" + d.spanText
  }
  if d.verbatim {
    return "\x00own\x00" + d.spanText
  }
  if combine || !d.typeOnly {
    return "v\x00" + d.specifier
  }
  return "t\x00" + d.specifier
}

// mergeBucket renders a bucket of same-key declarations. A single declaration
// (or an unmergeable conflict) is emitted from its original text; otherwise the
// declarations fold into one rebuilt statement.
func mergeBucket(group []siDecl, opts resolvedSortImportsOptions) []siEntry {
  if len(group) == 1 {
    return []siEntry{originalEntry(group[0])}
  }
  text, typeOnly, ok := renderMergedDecl(group, opts)
  if !ok {
    out := make([]siEntry, 0, len(group))
    for _, d := range group {
      out = append(out, originalEntry(d))
    }
    return out
  }
  return []siEntry{{specifier: group[0].specifier, typeOnly: typeOnly, text: text}}
}

// originalEntry wraps one declaration's untouched span text, attached comments
// included, as an entry.
func originalEntry(d siDecl) siEntry {
  return siEntry{specifier: d.specifier, typeOnly: d.typeOnly, text: d.spanText}
}

// renderMergedDecl folds a bucket of mergeable declarations into one statement.
// It returns the rendered text, whether the merged result is a type-only import,
// and an `ok` flag that is false when the declarations cannot be merged
// (conflicting default names, one local name for two imported names, a type-only
// default that cannot survive in a mixed value import, a type-only default
// alongside named bindings, or a bucket containing a namespace or verbatim
// declaration).
func renderMergedDecl(group []siDecl, opts resolvedSortImportsOptions) (string, bool, bool) {
  mergedTypeOnly := true
  for _, d := range group {
    if !d.typeOnly {
      mergedTypeOnly = false
    }
    // Namespace bindings and verbatim declarations are never mergeable: the
    // rebuilt statement carries no `* as ns` slot and would drop comment bytes.
    // Byte-identical declarations can still share the same key, so reject those
    // buckets here to preserve their original declarations.
    if d.namespace || d.verbatim {
      return "", false, false
    }
  }
  defaultName := ""
  defaultTypeOnly := false
  for _, d := range group {
    if d.defaultName == "" {
      continue
    }
    if defaultName != "" && defaultName != d.defaultName {
      return "", false, false
    }
    defaultName = d.defaultName
    defaultTypeOnly = d.typeOnly
  }
  // A type-only default cannot be expressed inside a mixed value import
  // (`import type Foo, { value }` would retype `value`).
  if defaultName != "" && defaultTypeOnly && !mergedTypeOnly {
    return "", false, false
  }
  specs, ok := collectMergedSpecs(group, mergedTypeOnly, opts.caseSensitive)
  if !ok {
    return "", false, false
  }
  if defaultName == "" && len(specs) == 0 {
    return "", false, false
  }
  // A type-only import cannot carry both a default binding and named bindings:
  // `import type D, { A } from "m"` is a syntax error (TS1363). Refuse the
  // merge so the declarations stay separate. (A type-only default with an
  // empty merged spec list still folds to `import type D from "m"`, which is
  // legal.)
  if mergedTypeOnly && defaultName != "" && len(specs) > 0 {
    return "", false, false
  }

  var b strings.Builder
  b.WriteString("import ")
  if mergedTypeOnly {
    b.WriteString("type ")
  }
  if defaultName != "" {
    b.WriteString(defaultName)
    if len(specs) > 0 {
      b.WriteString(", ")
    }
  }
  if len(specs) > 0 {
    b.WriteString("{ ")
    b.WriteString(strings.Join(specs, ", "))
    b.WriteString(" }")
  }
  b.WriteString(" from ")
  b.WriteString(group[0].specRaw)
  if group[0].semicolon {
    b.WriteString(";")
  }
  return b.String(), mergedTypeOnly, true
}

// collectMergedSpecs gathers, de-duplicates, and sorts the named specifiers of
// a merged declaration. A specifier from a type-only declaration folded into a
// mixed value import gains an inline `type ` prefix. Specifiers are
// de-duplicated by local binding name — keeping the value form, since one
// binding cannot be both a value and a type import — and ordered value before
// type, then by name. It reports false when one local name stands for two
// imported names: dropping either would hide the author's error.
func collectMergedSpecs(group []siDecl, mergedTypeOnly, caseSensitive bool) ([]string, bool) {
  type spec struct {
    name     string
    imported string
    isType   bool
    text     string
  }
  index := make(map[string]int)
  items := make([]spec, 0)
  for _, d := range group {
    for _, s := range d.named {
      text := s.text
      // Classify by AST flags, not a `"type "` text prefix. A binding literally
      // named `type` (`import { type as bar }`) has inlineType=false and must stay
      // a value specifier; a string-prefix check would mis-promote it to a type
      // specifier and skip the modifier when folding a type-only declaration.
      isType := s.inlineType
      if s.fromTypeOnlyDecl && !mergedTypeOnly {
        // A specifier from `import type { … }` carries no inline `type` modifier
        // (TS forbids it there), so folding into a mixed value import must add one.
        text = "type " + text
        isType = true
      }
      cur := spec{name: s.sortKey, imported: s.imported, isType: isType, text: text}
      if at, dup := index[s.sortKey]; dup {
        if items[at].imported != cur.imported {
          return nil, false
        }
        if items[at].isType && !cur.isType {
          items[at] = cur
        }
        continue
      }
      index[s.sortKey] = len(items)
      items = append(items, cur)
    }
  }
  sort.SliceStable(items, func(i, j int) bool {
    if items[i].isType != items[j].isType {
      return !items[i].isType
    }
    return foldCase(items[i].name, caseSensitive) < foldCase(items[j].name, caseSensitive)
  })
  texts := make([]string, len(items))
  for i, it := range items {
    texts[i] = it.text
  }
  return texts, true
}

// importStatementText returns the import declaration's source text,
// stripped of any leading whitespace/comment trivia.
func importStatementText(src string, decl *shimast.Node) string {
  start := shimscanner.SkipTrivia(src, decl.Pos())
  end := decl.End()
  if start < 0 || start > end || end > len(src) {
    return ""
  }
  return src[start:end]
}

// moduleSpecifierText returns the unquoted module specifier of an
// ImportDeclaration, or "" when the AST shape is unexpected.
func moduleSpecifierText(decl *shimast.Node) string {
  if decl == nil {
    return ""
  }
  imp := decl.AsImportDeclaration()
  if imp == nil || imp.ModuleSpecifier == nil {
    return ""
  }
  return stringLiteralText(imp.ModuleSpecifier)
}

// moduleSpecifierRaw returns the module specifier's source text including its
// surrounding quotes, so a merged declaration preserves the original quote
// style.
func moduleSpecifierRaw(src string, decl *shimast.Node) string {
  imp := decl.AsImportDeclaration()
  if imp == nil || imp.ModuleSpecifier == nil {
    return ""
  }
  start := shimscanner.SkipTrivia(src, imp.ModuleSpecifier.Pos())
  end := imp.ModuleSpecifier.End()
  if start < 0 || start > end || end > len(src) {
    return ""
  }
  return src[start:end]
}

// foldCase lowercases `s` unless case-sensitive ordering was requested.
func foldCase(s string, caseSensitive bool) string {
  if caseSensitive {
    return s
  }
  return strings.ToLower(s)
}

// specifierEntry is the sortable record captured for each named import or
// export specifier: the name used as the sort key, whether it is an inline
// `type` specifier (those sort after value specifiers), and the literal source
// text that gets re-emitted in canonical order.
type specifierEntry struct {
  key    string
  isType bool
  text   string
}

// reportNamedSpecifierSort reports a fix when an import's `{ a, b }` list
// is out of alphabetical order. The local binding name is the sort key.
func reportNamedSpecifierSort(ctx *Context, decl *shimast.Node, caseSensitive bool) {
  imp := decl.AsImportDeclaration()
  if imp == nil || imp.ImportClause == nil {
    return
  }
  clause := imp.ImportClause.AsImportClause()
  if clause == nil || clause.NamedBindings == nil {
    return
  }
  if clause.NamedBindings.Kind != shimast.KindNamedImports {
    return
  }
  named := clause.NamedBindings.AsNamedImports()
  if named == nil || named.Elements == nil {
    return
  }
  edit, ok := sortedSpecifierListEdit(
    ctx.File.Text(),
    clause.NamedBindings,
    named.Elements.Nodes,
    caseSensitive,
    func(spec *shimast.Node) (string, bool, bool) {
      s := spec.AsImportSpecifier()
      if s == nil {
        return "", false, false
      }
      name := identifierText(s.Name())
      return name, s.IsTypeOnly, name != ""
    },
  )
  if ok {
    ctx.ReportRangeFix(edit.Pos, edit.End, "Named import specifiers must be sorted alphabetically.", edit)
  }
}

// sortedSpecifierListEdit returns a fix when a named import or export
// specifier list is out of order: value specifiers before inline `type`
// specifiers, then by the name `keyOf` returns, matching
// prettier-plugin-sort-imports. `keyOf` reports false for an unexpected
// shape, which leaves the list alone.
//
// Safety policy: comment trivia between specifiers anchors the rule into a
// no-op. The rule rejoins specifier text with `", "`, which would discard any
// `/* x */` comment carried inside the list.
func sortedSpecifierListEdit(
  src string,
  braces *shimast.Node,
  specifiers []*shimast.Node,
  caseSensitive bool,
  keyOf func(*shimast.Node) (string, bool, bool),
) (TextEdit, bool) {
  if len(specifiers) < 2 || specifierListHasCommentTrivia(src, braces, specifiers) {
    return TextEdit{}, false
  }

  entries := make([]specifierEntry, 0, len(specifiers))
  for _, spec := range specifiers {
    name, isType, ok := keyOf(spec)
    if !ok {
      return TextEdit{}, false
    }
    start := shimscanner.SkipTrivia(src, spec.Pos())
    entries = append(entries, specifierEntry{
      key:    foldCase(name, caseSensitive),
      isType: isType,
      text:   src[start:spec.End()],
    })
  }
  less := func(i, j int) bool {
    if entries[i].isType != entries[j].isType {
      return !entries[i].isType
    }
    return entries[i].key < entries[j].key
  }
  if sort.SliceIsSorted(entries, less) {
    return TextEdit{}, false
  }
  sort.SliceStable(entries, less)
  firstStart := shimscanner.SkipTrivia(src, specifiers[0].Pos())
  lastEnd := specifiers[len(specifiers)-1].End()
  return TextEdit{Pos: firstStart, End: lastEnd, Text: joinSortedSpecifiers(entries)}, true
}

// joinSortedSpecifiers returns the specifier texts joined with ", " in their
// already-sorted order. The caller owns the sort; this is a formatting step only.
func joinSortedSpecifiers(entries []specifierEntry) string {
  texts := make([]string, len(entries))
  for i, e := range entries {
    texts[i] = e.text
  }
  return strings.Join(texts, ", ")
}

func init() {
  Register(formatSortImports{})
}
