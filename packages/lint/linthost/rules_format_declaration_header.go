package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// formatDeclarationHeader reflows the header of a class or interface
// declaration, its type-parameter list and `extends`/`implements`
// clauses up to the opening `{`, to match Prettier 3. The member body
// is never touched (members keep reflowing independently via
// format/print-width), so the rule edits only the byte range
// `[header start, '{']` and can never overlap a member edit.
//
// It reconstructs the header canonically and emits an edit only when the
// result differs from the source, so it both fixes a Prettier-2-style
// broken header and leaves an already-correct one alone (idempotent).
//
// Verified Prettier 3 shapes (printWidth W, the header overflows):
//
//   - Single heritage type, no type parameters -> kept inline (Prettier
//     never breaks a lone `extends X<Y>`), so the rule abstains.
//   - One clause with multiple types -> break before the keyword and keep
//     the types inline; explode them one-per-line only when that inline
//     line still overflows:
//     interface B
//     extends First, Second {
//   - Multiple clauses -> break before each keyword, types inline:
//     class C
//     extends Base
//     implements First, Second
//     {
//   - Opening brace placement -> Prettier moves `{` onto its own line only
//     for a class with a non-empty body; an interface and any empty body
//     keep it glued to the last header line (so `… implements X {}`).
//   - Type-parameter list overflow -> explode the `<...>` list (trailing
//     comma, `>` at the base indent), heritage inline after `>`:
//     interface D<
//     TKey extends string,
//     > extends Base<TKey> {
//     A single parameter whose `extends C = D` overflows breaks after `=`.
//
// Any combination the rule has not verified (e.g. type parameters AND a
// breaking heritage clause at once), a header carrying comments, or a
// type/parameter that is itself multi-line makes the rule ABSTAIN, so it
// never emits a header it cannot reproduce exactly.
type formatDeclarationHeader struct{ optionsRule }

type formatDeclarationHeaderOptions struct {
  PrintWidth    *int    `json:"printWidth"`
  TabWidth      *int    `json:"tabWidth"`
  UseTabs       *bool   `json:"useTabs"`
  EndOfLine     *string `json:"endOfLine"`
  TrailingComma string  `json:"trailingComma"`
}

func (formatDeclarationHeader) Name() string   { return "format/declaration-header" }
func (formatDeclarationHeader) IsFormat() bool { return true }

func (formatDeclarationHeader) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindClassDeclaration,
    shimast.KindInterfaceDeclaration,
  }
}

func (formatDeclarationHeader) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil || node == nil {
    return
  }
  typeParams, heritage, name := declarationHeaderParts(node)
  if name == nil {
    return
  }
  hasTypeParams := typeParams != nil && len(typeParams.Nodes) > 0
  hasHeritage := len(heritage) > 0
  if !hasTypeParams && !hasHeritage {
    return // nothing in the header to reflow
  }

  src := ctx.File.Text()
  nameEnd := name.End()
  if nameEnd <= 0 || nameEnd > len(src) {
    return
  }

  // The header line starts at the first non-whitespace byte of the line
  // holding the declaration name; decorators and modifiers on that line
  // are carried verbatim in the prefix.
  headerStart := lineFirstNonSpace(ctx.File, name.Pos())
  if headerStart < node.Pos() {
    // Other code stands in front on the line: a node begins where the token
    // before it ends. The declaration has no line of its own to lay out until
    // `format/statement-split` gives it one.
    return
  }

  // Locate the `{` that opens the body, scanning from the end of the
  // last header element so a `{` inside a type-parameter default does
  // not fool the search.
  scanFrom := nameEnd
  if hasTypeParams {
    // A type-parameter NodeList ends at the last parameter, before the
    // closing `>`. Advance past that `>` so the body-brace search does
    // not stop on it (the heritage case is already past it).
    scanFrom = maxInt(scanFrom, typeParams.End())
    if gt := findCloseTokenAfter(src, typeParams.End(), '>'); gt >= 0 {
      scanFrom = maxInt(scanFrom, gt+1)
    }
  }
  if hasHeritage {
    scanFrom = maxInt(scanFrom, heritage[len(heritage)-1].End())
  }
  bracePos := findCloseTokenAfter(src, scanFrom, '{')
  if bracePos < 0 {
    return
  }

  // Everything from the end of the verbatim prefix (the name) to the
  // brace is discarded and rebuilt element by element, so a comment
  // anywhere in that span would be lost, including one between the name
  // and `extends`, or between `extends` and its first type. Read the whole
  // [nameEnd, brace) region and abstain on any comment.
  gaps := commentGaps{src: src, cursor: nameEnd}
  if hasTypeParams && slices.ContainsFunc(typeParams.Nodes, gaps.commentAround) ||
    slices.ContainsFunc(heritage, gaps.commentAround) ||
    gapHasComment(src, gaps.cursor, bracePos) {
    return
  }

  layout := loadDeclarationHeaderLayout(ctx)
  // The prefix is the modifiers + keyword + name, which live between the
  // header line's first token and the name's end. Type parameters and
  // heritage are rebuilt separately, so anything after the name (incl.
  // newlines an already-broken header introduced) is not part of it.
  prefix := strings.TrimRight(src[headerStart:nameEnd], " \t")
  if strings.ContainsRune(prefix, '\n') {
    return // modifiers split across lines: abstain
  }

  // Gather verbatim element texts; abstain if any spans multiple lines.
  var paramTexts []string
  ok := true
  if hasTypeParams {
    paramTexts, ok = nodeTexts(src, typeParams.Nodes)
  }
  if !ok {
    return
  }
  clauses, ok := heritageClauseInfos(src, heritage)
  if !ok {
    return
  }

  base := src[lineStartOffset(ctx.File, headerStart):headerStart]
  startCol := visualWidth(base, layout.tabWidth)
  flat := prefix + flatTypeParams(paramTexts) + flatHeritage(clauses) + " {"
  region := src[headerStart : bracePos+1]

  // An empty body renders its closing `}` on the same line (`… {}`), so the
  // flat form is one column wider than the rebuilt region (which ends at the
  // `{`). Charge that column when deciding whether the header fits, or the
  // fit check is off by one against Prettier at the width boundary.
  isClass := node.Kind == shimast.KindClassDeclaration
  emptyBody := headerBodyIsEmpty(src, bracePos)
  flatExtra := 0
  if emptyBody {
    flatExtra = 1
  }

  var target string
  if startCol+visualWidth(flat, layout.tabWidth)+flatExtra <= layout.printWidth {
    target = flat
  } else if t, ok2 := singleGenericHeritageHeader(src, base, prefix, typeParams, heritage, layout); ok2 {
    // A lone heritage clause whose single generic type has two or more type
    // arguments breaks the argument list, not the clause (`extends Omit<\n …\n>`).
    target = t
  } else {
    // Prettier drops the opening brace onto its own line only for a class
    // with a non-empty body; an interface (any body) and an empty body
    // keep `{` glued to the last header line (so an empty body reads
    // `… {}`). isClass && !emptyBody captures that.
    brace := headerBrace(isClass, emptyBody, base, layout.eol)
    target, ok = brokenDeclarationHeader(src, base, prefix, typeParams, paramTexts, clauses, layout, brace, emptyBody, isClass)
    if !ok {
      return // unverified combination: abstain
    }
  }
  if target == region {
    return
  }
  ctx.ReportRangeFix(
    headerStart,
    bracePos+1,
    "Reflow class/interface header to match Prettier.",
    TextEdit{Pos: headerStart, End: bracePos + 1, Text: target},
  )
}

// declarationHeaderLayout bundles the resolved width/indent settings.
type declarationHeaderLayout struct {
  printWidth int
  tabWidth   int
  oneLevel   string
  // eol is the newline the reflow builders synthesize. It mirrors
  // loadFormatLayout: `"\n"` by default, `"\r\n"` under endOfLine:"crlf",
  // so a reflowed CRLF header stays consistently CRLF instead of gaining
  // lone LFs.
  eol string
  // typeParamComma puts a comma behind the last type parameter of a broken list.
  typeParamComma bool
}

func (l declarationHeaderLayout) indent(base string, depth int) string {
  return base + strings.Repeat(l.oneLevel, depth)
}

var formatDeclarationHeaderOptionsCache = newJSONOptionsCache[formatDeclarationHeaderOptions](nil)

func loadDeclarationHeaderLayout(ctx *Context) declarationHeaderLayout {
  opts, _ := formatDeclarationHeaderOptionsCache.getForContext(ctx)
  l := declarationHeaderLayout{
    printWidth: 80, tabWidth: 2, oneLevel: "  ", eol: "\n",
    typeParamComma: opts.TrailingComma != "none",
  }
  if opts.PrintWidth != nil && *opts.PrintWidth > 0 {
    l.printWidth = *opts.PrintWidth
  }
  if opts.TabWidth != nil && *opts.TabWidth > 0 {
    l.tabWidth = *opts.TabWidth
  }
  if opts.UseTabs != nil && *opts.UseTabs {
    l.oneLevel = "\t"
  } else if opts.TabWidth != nil && *opts.TabWidth > 0 {
    l.oneLevel = strings.Repeat(" ", *opts.TabWidth)
  }
  if opts.EndOfLine != nil && *opts.EndOfLine == "crlf" {
    l.eol = "\r\n"
  }
  return l
}

// heritageClauseText pairs a clause keyword with its type texts.
type heritageClauseText struct {
  keyword string
  types   []string
}

// declarationHeaderParts returns the type-parameter list, the heritage clauses,
// and the name node for a class or interface declaration, as the header spells
// them. A class in a JavaScript file also lists what `@template` and
// `@implements` declare in the comment above it.
func declarationHeaderParts(node *shimast.Node) (*shimast.NodeList, []*shimast.Node, *shimast.Node) {
  var typeParams, heritage *shimast.NodeList
  switch node.Kind {
  case shimast.KindClassDeclaration:
    if d := node.AsClassDeclaration(); d != nil {
      typeParams, heritage = d.TypeParameters, d.HeritageClauses
    }
  case shimast.KindInterfaceDeclaration:
    if d := node.AsInterfaceDeclaration(); d != nil {
      typeParams, heritage = d.TypeParameters, d.HeritageClauses
    }
  default:
    return nil, nil, nil
  }
  if typeParams != nil && slices.ContainsFunc(typeParams.Nodes, isJSDocGraft) {
    typeParams = nil
  }
  var clauses []*shimast.Node
  if heritage != nil {
    clauses = authoredNodes(heritage.Nodes)
  }
  return typeParams, clauses, node.Name()
}

// nodeTexts returns the trimmed verbatim source of each node. ok is false if
// any node spans multiple lines, so the caller abstains rather than collapsing
// a multi-line element.
func nodeTexts(src string, nodes []*shimast.Node) ([]string, bool) {
  out := make([]string, 0, len(nodes))
  for _, n := range nodes {
    if n == nil {
      return nil, false
    }
    s := shimscanner.SkipTrivia(src, n.Pos())
    e := n.End()
    if s < 0 || e < s || e > len(src) {
      return nil, false
    }
    text := strings.TrimRight(src[s:e], " \t")
    if strings.ContainsRune(text, '\n') {
      return nil, false
    }
    out = append(out, text)
  }
  return out, true
}

// heritageClauseInfos extracts keyword + type texts for each heritage
// clause. ok is false on any multi-line type, so the caller abstains.
func heritageClauseInfos(src string, clauses []*shimast.Node) ([]heritageClauseText, bool) {
  out := make([]heritageClauseText, 0, len(clauses))
  for _, clauseNode := range clauses {
    if clauseNode == nil {
      return nil, false
    }
    clause := clauseNode.AsHeritageClause()
    if clause == nil || clause.Types == nil {
      return nil, false
    }
    keyword := "implements"
    if clause.Token == shimast.KindExtendsKeyword {
      keyword = "extends"
    }
    types, ok := nodeTexts(src, authoredNodes(clause.Types.Nodes))
    if !ok || len(types) == 0 {
      return nil, false
    }
    out = append(out, heritageClauseText{keyword: keyword, types: types})
  }
  return out, true
}

func flatTypeParams(params []string) string {
  if len(params) == 0 {
    return ""
  }
  return "<" + strings.Join(params, ", ") + ">"
}

func flatHeritage(clauses []heritageClauseText) string {
  var b strings.Builder
  for _, c := range clauses {
    b.WriteString(" ")
    b.WriteString(c.keyword)
    b.WriteString(" ")
    b.WriteString(strings.Join(c.types, ", "))
  }
  return b.String()
}

// brokenDeclarationHeader builds the multi-line header for the verified
// strategies, or returns ok=false for an unverified combination. `base`
// is the declaration line's leading indent; continuation lines indent
// from it while the first line keeps its existing indent (the edit
// starts at the line's first non-space byte).
func brokenDeclarationHeader(
  src string,
  base string,
  prefix string,
  typeParams *shimast.NodeList,
  paramTexts []string,
  clauses []heritageClauseText,
  layout declarationHeaderLayout,
  brace string,
  emptyBody bool,
  isClass bool,
) (string, bool) {
  hasTypeParams := len(paramTexts) > 0
  switch {
  case len(clauses) >= 2:
    if hasTypeParams {
      return "", false
    }
    return multiClauseHeader(prefix, clauses, layout, base, brace), true
  case len(clauses) == 1 && len(clauses[0].types) >= 2:
    if hasTypeParams {
      return "", false
    }
    return multiTypeHeader(prefix, clauses[0], layout, base, brace, emptyBody), true
  case hasTypeParams:
    return typeParamExplodeHeader(src, base, prefix, typeParams, clauses, layout, isClass), true
  }
  return "", false
}

// interfaceHeritageOnOwnLine reports whether Prettier moves a broken-type-
// parameter interface's heritage onto its own line. Verified against Prettier
// 3: it does so only for a single `extends` clause whose single type is a
// qualified name (`extends IPage.IRequest`), a member expression. A bare
// identifier (`extends IBase`, any length) and a generic type (`extends
// Base<T>`) both stay inline after `>`. A class always keeps the heritage
// inline regardless. The `.`-and-no-`<` test distinguishes the qualified
// non-generic case; a generic-qualified type (`A.B<C>`) is left inline,
// unverified, so the rule never invents a break it has not confirmed.
func interfaceHeritageOnOwnLine(isClass bool, clauses []heritageClauseText) bool {
  if isClass || len(clauses) != 1 {
    return false
  }
  c := clauses[0]
  if c.keyword != "extends" || len(c.types) != 1 {
    return false
  }
  return strings.Contains(c.types[0], ".") && !strings.Contains(c.types[0], "<")
}

// multiClauseHeader: break before each keyword. Per clause, the types stay
// inline (`implements A, B`) when they fit, and break onto their own line(s) at
// the next indent level when the inline clause overflows. A single-type clause
// is no exception inside a multi-clause header: Prettier breaks after the
// keyword and drops the lone type to the next line when `keyword Type<…>` would
// overflow (`implements\n    ITreeRenderer<…>`), generic or not. (A lone
// single-clause header behaves differently and never reaches here, a single
// generic type breaks its argument list, a single bare name stays inline.) Only
// a class carries multiple clauses (`extends` + `implements`), so `brace` is the
// class brace placement decided by the caller; when it is glued (` {`, an empty
// class body) it shares the final clause's line and is charged against that
// clause's fit check.
func multiClauseHeader(prefix string, clauses []heritageClauseText, layout declarationHeaderLayout, base, brace string) string {
  var b strings.Builder
  b.WriteString(prefix)
  indent1 := layout.indent(base, 1)
  indent2 := layout.indent(base, 2)
  for ci, c := range clauses {
    b.WriteString(layout.eol)
    b.WriteString(indent1)
    b.WriteString(c.keyword)
    inlineWidth := visualWidth(indent1+c.keyword+" "+strings.Join(c.types, ", "), layout.tabWidth)
    if ci == len(clauses)-1 && !strings.HasPrefix(brace, layout.eol) {
      // A class glues its brace only above an empty body, whose `}` follows.
      inlineWidth += visualWidth(brace, layout.tabWidth) + 1
    }
    if inlineWidth <= layout.printWidth {
      b.WriteString(" ")
      b.WriteString(strings.Join(c.types, ", "))
      continue
    }
    for i, t := range c.types {
      b.WriteString(layout.eol)
      b.WriteString(indent2)
      b.WriteString(t)
      if i < len(c.types)-1 {
        b.WriteString(",")
      }
    }
  }
  b.WriteString(brace)
  return b.String()
}

// multiTypeHeader renders a single heritage clause with two or more types.
// Prettier breaks before the keyword and first tries to keep the types
// inline on that continuation line (`extends A, B, C`); it only explodes
// them one-per-line when the inline line itself still overflows. `brace`
// carries the caller's brace placement; when glued it shares the final
// line, so it is charged against the width budget for the tier decision.
func multiTypeHeader(prefix string, clause heritageClauseText, layout declarationHeaderLayout, base, brace string, emptyBody bool) string {
  indent1 := layout.indent(base, 1)
  inline := indent1 + clause.keyword + " " + strings.Join(clause.types, ", ")
  inlineWidth := visualWidth(inline, layout.tabWidth)
  if !strings.HasPrefix(brace, layout.eol) {
    inlineWidth += visualWidth(brace, layout.tabWidth)
  }
  if emptyBody {
    // An empty body renders its `}` on the inline line (`… {}`), one column
    // past the `{` in `brace`; charge it so the fit check matches Prettier at
    // the width boundary instead of keeping a 1-over header inline.
    inlineWidth++
  }
  if inlineWidth <= layout.printWidth {
    return prefix + layout.eol + inline + brace
  }

  var b strings.Builder
  b.WriteString(prefix)
  b.WriteString(layout.eol)
  b.WriteString(indent1)
  b.WriteString(clause.keyword)
  for i, t := range clause.types {
    b.WriteString(layout.eol)
    b.WriteString(layout.indent(base, 2))
    b.WriteString(t)
    if i < len(clause.types)-1 {
      b.WriteString(",")
    } else {
      b.WriteString(brace)
    }
  }
  return b.String()
}

// singleGenericHeritageHeader handles the Prettier-3 shape for a lone
// heritage clause whose single type is generic with two or more type
// arguments: instead of breaking before the keyword, Prettier keeps
// `<keyword> <TypeName><` on the first line and breaks the type-argument
// list one per line, with `>` back at the declaration's base indent and
// the brace glued:
//
//  export class C implements Serializer<
//    any,
//    KafkaRequest | Promise<KafkaRequest>
//  > {
//
// The list takes no trailing comma (Prettier omits it for heritage type
// arguments) and the brace stays glued even for a class with a non-empty
// body. Returns ok=false for any shape it has not verified, type
// parameters present, more than one clause or type, a non-generic type, a
// single type argument (Prettier leaves `extends Base<OneArg>` inline even
// when it overflows), or a multi-line argument, so the caller falls back
// to the clause-breaking strategies or abstains.
//
// On a second pass the rewritten type spans multiple lines, so
// heritageClauseInfos abstains before this point and the broken form is a
// stable fixed point.
func singleGenericHeritageHeader(src, base, prefix string, typeParams *shimast.NodeList, heritage []*shimast.Node, layout declarationHeaderLayout) (string, bool) {
  if typeParams != nil && len(typeParams.Nodes) > 0 {
    return "", false
  }
  if len(heritage) != 1 || heritage[0] == nil {
    return "", false
  }
  clause := heritage[0].AsHeritageClause()
  if clause == nil || clause.Types == nil {
    return "", false
  }
  types := authoredNodes(clause.Types.Nodes)
  if len(types) != 1 || types[0] == nil {
    return "", false
  }
  typeNode := types[0]
  // An interface's `extends` and a class's `implements` element is a type
  // reference when it names an entity; other elements keep the expression form.
  var typeArguments *shimast.NodeList
  if typeNode.Kind == shimast.KindTypeReference {
    typeArguments = typeNode.AsTypeReferenceNode().TypeArguments
  } else if ewta := typeNode.AsExpressionWithTypeArguments(); ewta != nil {
    typeArguments = ewta.TypeArguments
  }
  if typeArguments == nil || len(authoredNodes(typeArguments.Nodes)) < 2 {
    return "", false
  }
  nameStart := shimscanner.SkipTrivia(src, typeNode.Pos())
  ltPos := typeArgsStart(src, typeArguments)
  if nameStart < 0 || ltPos <= nameStart {
    return "", false
  }
  // heritageClauseInfos already refused a type that spans lines.
  typeName := strings.TrimRight(src[nameStart:ltPos], " \t")
  args, ok := nodeTexts(src, typeArguments.Nodes)
  if !ok {
    return "", false
  }
  keyword := "implements"
  if clause.Token == shimast.KindExtendsKeyword {
    keyword = "extends"
  }

  var b strings.Builder
  b.WriteString(prefix)
  b.WriteString(" ")
  b.WriteString(keyword)
  b.WriteString(" ")
  b.WriteString(typeName)
  b.WriteString("<")
  b.WriteString(layout.eol)
  for i, a := range args {
    b.WriteString(layout.indent(base, 1))
    b.WriteString(a)
    if i < len(args)-1 {
      b.WriteString(",")
    }
    b.WriteString(layout.eol)
  }
  b.WriteString(base)
  b.WriteString("> {")
  return b.String(), true
}

// headerBrace returns the opening-brace fragment that closes a broken
// header. Prettier puts `{` on its own line only for a class with a
// non-empty body; an interface and any empty body keep it glued to the
// last header line. `eol` is the synthesized newline (LF or CRLF) so the
// own-line brace matches the file's line endings.
func headerBrace(isClass, emptyBody bool, base, eol string) string {
  if isClass && !emptyBody {
    return eol + base + "{"
  }
  return " {"
}

// headerBodyIsEmpty reports whether the body opened at bracePos holds no
// members, its first non-whitespace byte is the closing `}`. A body with
// a comment counts as non-empty (conservative: the comment keeps the
// brace where the source had it rather than forcing a glue).
func headerBodyIsEmpty(src string, bracePos int) bool {
  for i := bracePos + 1; i < len(src); i++ {
    switch src[i] {
    case ' ', '\t', '\r', '\n':
      continue
    case '}':
      return true
    default:
      return false
    }
  }
  return false
}

// typeParamExplodeHeader: explode the `<...>` list, heritage inline after `>`.
func typeParamExplodeHeader(
  src string,
  base string,
  prefix string,
  typeParams *shimast.NodeList,
  clauses []heritageClauseText,
  layout declarationHeaderLayout,
  isClass bool,
) string {
  var b strings.Builder
  b.WriteString(prefix)
  b.WriteString("<")
  b.WriteString(layout.eol)
  paramIndent := layout.indent(base, 1)
  for i, p := range typeParams.Nodes {
    comma := ""
    if layout.typeParamComma || i < len(typeParams.Nodes)-1 {
      comma = ","
    }
    b.WriteString(renderExplodedTypeParam(src, p, layout, paramIndent, comma))
    b.WriteString(layout.eol)
  }
  b.WriteString(base)
  b.WriteString(">")
  if interfaceHeritageOnOwnLine(isClass, clauses) {
    // Interface with a qualified heritage type: Prettier breaks before the
    // `extends`, indented one level past the `>`:
    //
    //   >
    //     extends IPage.IRequest {
    c := clauses[0]
    b.WriteString(layout.eol)
    b.WriteString(layout.indent(base, 1))
    b.WriteString(c.keyword)
    b.WriteString(" ")
    b.WriteString(c.types[0])
  } else {
    b.WriteString(flatHeritage(clauses))
  }
  b.WriteString(" {")
  return b.String()
}

// renderExplodedTypeParam renders one type parameter and the comma behind it on
// its indented line, breaking after `=` when `name extends C = Default`
// overflows.
func renderExplodedTypeParam(src string, p *shimast.Node, layout declarationHeaderLayout, paramIndent, comma string) string {
  start := shimscanner.SkipTrivia(src, p.Pos())
  end := p.End()
  if start < 0 || end < start || end > len(src) {
    return paramIndent + comma
  }
  full := strings.TrimRight(src[start:end], " \t") + comma
  decl := p.AsTypeParameterDeclaration()
  // Break after `=` only when the flat parameter line overflows and the
  // parameter has a default; Prettier hangs the default one level deeper.
  if decl != nil && decl.DefaultType != nil {
    flatWidth := visualWidth(paramIndent, layout.tabWidth) + visualWidth(full, layout.tabWidth)
    if flatWidth > layout.printWidth {
      defStart := shimscanner.SkipTrivia(src, decl.DefaultType.Pos())
      // Guard the slice: defStart must sit strictly inside the parameter
      // (between its name and end) for the head/default split to be sound.
      if defStart > start && defStart < end {
        head := strings.TrimRight(src[start:defStart], " \t") // ends in `=`
        def := strings.TrimSpace(src[defStart:end])
        if head != "" && def != "" {
          return paramIndent + head + layout.eol + paramIndent + layout.oneLevel + def + comma
        }
      }
    }
  }
  return paramIndent + full
}

// lineFirstNonSpace returns the offset of the first non-space, non-tab
// byte on the line containing `pos`.
func lineFirstNonSpace(file *shimast.SourceFile, pos int) int {
  src := file.Text()
  i := lineStartOffset(file, pos)
  for i < len(src) && (src[i] == ' ' || src[i] == '\t') {
    i++
  }
  return i
}

func maxInt(a, b int) int {
  if a > b {
    return a
  }
  return b
}

func init() {
  Register(formatDeclarationHeader{})
}
