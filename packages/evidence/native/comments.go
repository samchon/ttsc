package evidence

// Parser-aware comment enumeration.
//
// This is a copy of the enumeration `@ttsc/lint` performs for its own rules,
// carried here rather than imported from it. `@ttsc/lint` is a peer dependency
// with a published range, and this package ships Go **source** into a
// consumer's build against whichever version they installed. A helper this file
// took from that package would compile here and fail there for every consumer
// on a release that predates it, which is what a benchmark fixture proved by
// refusing `undefined: astutil.ForEachComment`. What crosses that boundary is
// the published rule API and nothing else.

import (
  "sort"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

type sourceSpan struct {
  pos int
  end int
}

// forEachComment visits every real comment in `file` in source order.
//
// TypeScript's parser, rather than a context-free scanner, owns the lexical
// goal for regular expressions, templates, and JSX. The parsed AST retains
// those context-sensitive tokens as exact spans. We treat those spans as
// opaque and scan only the gaps between them, where slash-shaped bytes are
// ordinary JavaScript trivia or punctuation. This preserves the scanner's
// complete comment and line-terminator behavior without guessing whether a
// slash is division, manually tracking template braces, or special-casing JSX
// strings.
func forEachComment(file *shimast.SourceFile, visit func(kind shimast.Kind, pos, end int)) {
  text := file.Text()
  scanner := shimscanner.NewScanner()
  cursor := 0
  for _, span := range parserOpaqueTokenSpans(file) {
    scanCommentGap(scanner, text, cursor, span.pos, visit)
    cursor = max(cursor, span.end)
  }
  scanCommentGap(scanner, text, cursor, len(text), visit)
}

// parserOpaqueTokenSpans returns the ordered source ranges of the parser-owned
// tokens whose contents a context-free scanner cannot classify: strings,
// regex literals, template heads/middles/tails, and JSX text. Numeric literals,
// identifiers, keywords, and punctuation remain in the scanned gaps because
// they cannot contain comment-shaped source bytes; keeping them there avoids a
// scanner reset for every ordinary token.
func parserOpaqueTokenSpans(file *shimast.SourceFile) []sourceSpan {
  spans := make([]sourceSpan, 0)
  var walk func(*shimast.Node) bool
  walk = func(node *shimast.Node) bool {
    if parserOpaqueTokenKind(node.Kind) {
      pos := shimscanner.GetTokenPosOfNode(node, file, false /*includeJSDoc*/)
      if pos >= 0 && node.End() > pos && node.End() <= len(file.Text()) {
        spans = append(spans, sourceSpan{pos: pos, end: node.End()})
      }
      return false
    }
    node.ForEachChild(walk)
    return false
  }
  walk(file.AsNode())
  sort.Slice(spans, func(i, j int) bool { return spans[i].pos < spans[j].pos })
  return spans
}

func parserOpaqueTokenKind(kind shimast.Kind) bool {
  return kind >= shimast.KindStringLiteral && kind <= shimast.KindLastLiteralToken ||
    kind >= shimast.KindFirstTemplateToken && kind <= shimast.KindLastTemplateToken
}

// scanCommentGap scans one parser-classified non-token gap. Context-sensitive
// token bodies never enter this function, so every comment trivia token it
// returns is a real source comment. Scanning the isolated gap also preserves
// CRLF and Unicode line-terminator behavior without range arithmetic in a
// second comment parser.
func scanCommentGap(scanner *shimscanner.Scanner, text string, from, to int, visit func(kind shimast.Kind, pos, end int)) {
  if to <= from {
    return
  }
  scanner.SetText(text[from:to])
  scanner.SetSkipTrivia(false)
  for {
    kind := scanner.Scan()
    switch kind {
    case shimast.KindEndOfFile:
      return
    case shimast.KindSingleLineCommentTrivia, shimast.KindMultiLineCommentTrivia:
      visit(kind, from+scanner.TokenStart(), from+scanner.TokenEnd())
    }
  }
}
