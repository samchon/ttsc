// Shared parser-aware comment enumeration for every rule or pass that needs
// exact comment byte ranges (inline directives, ban-ts-comment, JSDoc blocks,
// clause-join formatting, and the unicorn prefer-simple-condition-first and
// prevent-abbreviations rules).
package linthost

import (
  "cmp"
  "slices"
  "strings"
  "sync"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

type commentToken struct {
  kind shimast.Kind
  pos  int
  end  int
}

type sourceSpan struct {
  pos int
  end int
}

// sharedFileComments is the comments of one file for its inline directives and
// both of its walks.
type sharedFileComments struct {
  once   sync.Once
  tokens []commentToken
}

func (s *sharedFileComments) get(file *shimast.SourceFile) []commentToken {
  s.once.Do(func() {
    forEachCommentToken(file, func(kind shimast.Kind, pos, end int) {
      s.tokens = append(s.tokens, commentToken{kind: kind, pos: pos, end: end})
    })
  })
  return s.tokens
}

// forEachFileComment visits the comments of the file of ctx as
// forEachCommentToken does, and scans a file once for all its rules.
func forEachFileComment(ctx *Context, visit func(kind shimast.Kind, pos, end int)) {
  for _, comment := range fileComments(ctx) {
    visit(comment.kind, comment.pos, comment.end)
  }
}

// fileComments returns the comments of the file of ctx in source order.
func fileComments(ctx *Context) []commentToken {
  if ctx.shared == nil {
    return new(sharedFileComments).get(ctx.File)
  }
  return ctx.shared.comments.get(ctx.File)
}

// commentsBetween returns the comments that begin in the range [from, to) of the
// file. Text of a string, a template, a regular expression or JSX is no comment.
func commentsBetween(ctx *Context, from, to int) []commentToken {
  comments := fileComments(ctx)
  atOrBehind := func(offset int) int {
    index, _ := slices.BinarySearchFunc(comments, offset, func(comment commentToken, offset int) int {
      return cmp.Compare(comment.pos, offset)
    })
    return index
  }
  first := atOrBehind(from)
  return comments[first:max(first, atOrBehind(to))]
}

// hasCommentBetween reports whether a comment begins in the range [from, to) of
// the file. A fix that keeps only a part of the range it replaces asks this of
// the rest, where it would delete the comment without a word.
func hasCommentBetween(ctx *Context, from, to int) bool {
  return len(commentsBetween(ctx, from, to)) != 0
}

// forEachCommentToken visits every real comment in `file` once, in source
// order. It walks the tree and scans the text each time, so a rule reads the
// comments through forEachFileComment.
//
// TypeScript's parser, rather than a context-free scanner, owns the lexical
// goal for regular expressions, templates, and JSX. The parsed AST retains
// those context-sensitive tokens as exact spans. We treat those spans as
// opaque and scan only the gaps between them, where slash-shaped bytes are
// ordinary JavaScript trivia or punctuation. This preserves the scanner's
// complete comment and line-terminator behavior without guessing whether a
// slash is division, manually tracking template braces, or special-casing JSX
// strings. The spans arrive merged and sorted, so the gaps between them are
// disjoint and ordered, and so are the comments they hold. A gap without a
// comment opener is not scanned.
func forEachCommentToken(file *shimast.SourceFile, visit func(kind shimast.Kind, pos, end int)) {
  text := file.Text()
  if !hasCommentOpener(text) {
    return
  }
  gapScanner := shimscanner.NewScanner()
  scan := func(from, to int) {
    if from < to && hasCommentOpener(text[from:to]) {
      scanCommentGap(gapScanner, text, from, to, visit)
    }
  }
  cursor := 0
  for _, span := range parserOpaqueTokenSpans(file) {
    scan(cursor, span.pos)
    cursor = max(cursor, span.end)
  }
  scan(cursor, len(text))
}

func hasCommentOpener(text string) bool {
  return strings.Contains(text, "//") || strings.Contains(text, "/*")
}

// isJSDocGraft reports whether node is the root of a subtree the parser copied
// out of a JSDoc comment. In a JavaScript file the types of `@type`, `@param`,
// `@template`, `@typedef` and their like become ordinary nodes of the code
// behind the comment, with positions inside that comment. Only the root of a
// copy carries the flag, so a walk must not descend below it.
func isJSDocGraft(node *shimast.Node) bool {
  return node != nil && node.Flags&shimast.NodeFlagsReparsed != 0
}

// isJSDocCast reports whether node is the assertion the parser wrapped around an
// expression for a `/** @type {T} */` or `@satisfies` comment. Its type is a
// graft, and the expression inside is the code's own.
func isJSDocCast(node *shimast.Node) bool {
  return (node.Kind == shimast.KindAsExpression || node.Kind == shimast.KindSatisfiesExpression) &&
    isJSDocGraft(node.Type())
}

// authoredNodes returns the nodes the code itself spells, without the grafts.
func authoredNodes(nodes []*shimast.Node) []*shimast.Node {
  if !slices.ContainsFunc(nodes, isJSDocGraft) {
    return nodes
  }
  return slices.DeleteFunc(slices.Clone(nodes), isJSDocGraft)
}

// parserOpaqueTokenSpans returns merged source ranges for the parser-owned
// tokens whose contents a context-free scanner cannot classify: strings,
// regex literals, template heads/middles/tails, and JSX text. Numeric literals,
// identifiers, keywords, and punctuation remain in the scanned gaps because
// they cannot contain comment-shaped source bytes; keeping them there avoids a
// scanner reset for every ordinary token. A string inside a JSDoc type is not a
// token of the code: its span would cut the comment that holds it in two.
func parserOpaqueTokenSpans(file *shimast.SourceFile) []sourceSpan {
  spans := make([]sourceSpan, 0)
  var walk func(*shimast.Node)
  childCB := func(child *shimast.Node) bool {
    walk(child)
    return false
  }
  walk = func(node *shimast.Node) {
    if node == nil || isJSDocGraft(node) {
      return
    }
    if parserOpaqueTokenKind(node.Kind) {
      pos := shimscanner.GetTokenPosOfNode(node, file, false /*includeJSDoc*/)
      if pos >= 0 && node.End() > pos && node.End() <= len(file.Text()) {
        spans = append(spans, sourceSpan{pos: pos, end: node.End()})
      }
      return
    }
    node.ForEachChild(childCB)
  }
  walk(file.AsNode())
  slices.SortFunc(spans, func(a, b sourceSpan) int { return cmp.Compare(a.pos, b.pos) })
  if len(spans) < 2 {
    return spans
  }
  merged := spans[:1]
  for _, span := range spans[1:] {
    last := &merged[len(merged)-1]
    if span.pos <= last.end {
      if span.end > last.end {
        last.end = span.end
      }
      continue
    }
    merged = append(merged, span)
  }
  return merged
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
  if scanner == nil || from < 0 || to <= from || to > len(text) {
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
