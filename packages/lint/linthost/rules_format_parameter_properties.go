package linthost

import (
  "slices"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// formatParameterProperties breaks a constructor's parameter list onto
// one-parameter-per-line when it declares parameter properties, matching
// Prettier 3. Prettier forces the break whenever a constructor has more
// than one parameter and at least one carries a parameter-property
// modifier, regardless of whether the flat form fits printWidth:
//
//  constructor(
//    private readonly repo: Repository,
//    private readonly logger: Logger,
//  ) {}
//
// A single parameter property stays inline (`constructor(private x: T)`),
// and a constructor with no parameter property is left to the ordinary
// width-driven reflow. The rule rewrites only the `(...)` parameter
// region and emits no trailing comma, format/trailing-comma adds it on
// the now-multi-line list, so the two rules stay disjoint. Idempotent:
// a list whose parameters and closing parenthesis all start their own line is
// skipped.
type formatParameterProperties struct{ optionsRule }

// formatParameterPropertiesOptions carries the indentation + EOL settings
// the rewrite needs. The config layer mirrors
// format.tabWidth/useTabs/endOfLine in.
type formatParameterPropertiesOptions struct {
  TabWidth  *int    `json:"tabWidth"`
  UseTabs   *bool   `json:"useTabs"`
  EndOfLine *string `json:"endOfLine"`
}

var formatParameterPropertiesOptionsCache = newJSONOptionsCache[formatParameterPropertiesOptions](nil)

func (formatParameterProperties) Name() string   { return "format/parameter-properties" }
func (formatParameterProperties) IsFormat() bool { return true }

func (formatParameterProperties) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindConstructor}
}

func (formatParameterProperties) Check(ctx *Context, node *shimast.Node) {
  if ctx == nil || ctx.File == nil || node == nil {
    return
  }
  ctor := node.AsConstructorDeclaration()
  if ctor == nil || ctor.Parameters == nil {
    return
  }
  params := ctor.Parameters.Nodes
  // Prettier only force-breaks when there is more than one parameter; a
  // lone parameter property stays inline.
  if len(params) < 2 || !anyParameterProperty(params) {
    return
  }

  src := ctx.File.Text()
  // The constructor must be the first token on its line so its leading
  // whitespace is a sound base indent; otherwise abstain.
  ctorStart := shimscanner.SkipTrivia(src, node.Pos())
  if ctorStart < 0 || ctorStart > len(src) {
    return
  }
  lineStart := lineStartOffset(ctx.File, ctorStart)
  for i := lineStart; i < ctorStart; i++ {
    if src[i] != ' ' && src[i] != '\t' {
      return
    }
  }
  indent := src[lineStart:ctorStart]

  // Locate the `(` immediately preceding the first parameter (scanning
  // back over whitespace only, so a parameter decorator's own `(` is
  // never mistaken for it) and the matching `)`.
  firstStart := shimscanner.SkipTrivia(src, params[0].Pos())
  openPos := -1
  for i := firstStart - 1; i >= 0; i-- {
    c := src[i]
    if c == '(' {
      openPos = i
      break
    }
    if c != ' ' && c != '\t' && c != '\r' && c != '\n' {
      return
    }
  }
  if openPos < 0 {
    return
  }
  closePos := findCloseTokenAfter(src, ctor.Parameters.End(), ')')
  if closePos < 0 {
    return
  }
  region := src[openPos : closePos+1]
  if strings.ContainsRune(region, '\n') {
    ownLine := func(pos int) bool {
      return isIndentation(src[lineStartOffset(ctx.File, pos):pos])
    }
    broken := ownLine(closePos)
    for _, param := range params {
      start := shimscanner.SkipTrivia(src, param.Pos())
      // Moving a parameter over several lines would leave its inner lines behind.
      if sliceContainsNewline(src, start, param.End()) {
        return
      }
      broken = broken && ownLine(start)
    }
    if broken {
      return
    }
  }
  // The rewrite copies each parameter with the comments inside it. One outside
  // of them would be lost, so abstain.
  gaps := commentGaps{src: src, cursor: openPos}
  if slices.ContainsFunc(params, gaps.commentBefore) || gapHasComment(src, gaps.cursor, closePos) {
    return
  }

  opts, _ := formatParameterPropertiesOptionsCache.getForContext(ctx)
  oneLevel := "  "
  if opts.UseTabs != nil && *opts.UseTabs {
    oneLevel = "\t"
  } else if opts.TabWidth != nil && *opts.TabWidth > 0 {
    oneLevel = strings.Repeat(" ", *opts.TabWidth)
  }
  // The synthesized break mirrors loadFormatLayout: `"\n"` by default,
  // `"\r\n"` under endOfLine:"crlf", so a broken CRLF constructor keeps
  // consistent line endings instead of gaining lone LFs.
  eol := "\n"
  if opts.EndOfLine != nil && *opts.EndOfLine == "crlf" {
    eol = "\r\n"
  }
  inner := indent + oneLevel

  var b strings.Builder
  b.WriteString("(")
  b.WriteString(eol)
  for i, p := range params {
    if p == nil {
      return
    }
    ps := shimscanner.SkipTrivia(src, p.Pos())
    pe := p.End()
    if ps < 0 || pe < ps || pe > len(src) {
      return
    }
    b.WriteString(inner)
    b.WriteString(strings.TrimRight(src[ps:pe], " \t"))
    if i < len(params)-1 {
      b.WriteByte(',')
    }
    b.WriteString(eol)
  }
  b.WriteString(indent)
  b.WriteByte(')')
  ctx.ReportRangeFix(
    openPos,
    closePos+1,
    "Constructor with parameter properties should list one parameter per line.",
    TextEdit{Pos: openPos, End: closePos + 1, Text: b.String()},
  )
}

// anyParameterProperty reports whether any parameter is a parameter property.
// It defers to the package's shared `isParameterProperty` so one definition
// answers the question for every rule that asks it; restating the modifier set
// here is what left `override` out and made this rule abstain on a legal
// parameter property Prettier breaks.
func anyParameterProperty(params []*shimast.Node) bool {
  for _, p := range params {
    if isParameterProperty(p) {
      return true
    }
  }
  return false
}

func init() {
  Register(formatParameterProperties{})
}
