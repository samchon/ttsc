package linthost

import (
  "strings"
  "unicode"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// statementSpan is the movable source range of one statement in a statement
// list: the statement plus the comments attached to it.
//
// Statement sorters (`format/sort-imports`, `format/sort-exports`) move whole
// spans so a comment always travels with the statement it annotates. The
// attachment policy is purely positional:
//
//   - A comment that starts on the line where the previous statement ends is a
//     trailing comment of that previous statement.
//   - The comments directly above a statement, with no blank line between them
//     and the statement, are attached leading comments.
//   - Any other comment, one followed by a blank line, is detached. It stays in
//     place and marks the statement after it as `detachedBefore`, so sorters
//     never move a statement across it.
//
// The first statement of a source file is special: the comments above it are a
// file header (license, `// @ts-nocheck`, triple-slash directives, pragmas)
// and stay in place. A statement's JSDoc and TypeScript error-suppression
// directives still move with that statement.
type statementSpan struct {
  // start is the first byte of the attached leading comments, or the
  // statement's first token when it has none.
  start int
  // tokenStart is the statement's first token.
  tokenStart int
  // end is the end of the trailing same-line comment, or the statement's own
  // end when it has none.
  end int
  // detachedBefore reports a detached comment (or an unexpected trivia byte)
  // between this statement and the previous one.
  detachedBefore bool
  // pinned keeps a statement with a detached TypeScript directive in place.
  // The directive can still apply to it across blank lines.
  pinned bool
  // headerComment records a stationary comment directly before the first
  // statement. Import merging preserves that declaration as a distinct entry.
  headerComment bool
}

// computeStatementSpans returns one span per statement of a statement list.
// `fileHeader` is true for a source file's top-level list, whose first
// statement keeps its header comments in place.
//
// The scan reads only the trivia between statements, which by construction
// holds whitespace and comments. A byte that is neither marks the gap as
// detached instead of guessing, so an unforeseen trivia shape can only make
// sorters do less.
func computeStatementSpans(src string, stmts []*shimast.Node, fileHeader bool) []statementSpan {
  spans := make([]statementSpan, len(stmts))
  boundary := 0
  if len(stmts) > 0 && stmts[0] != nil {
    boundary = stmts[0].Pos()
  }
  for i, stmt := range stmts {
    if stmt == nil {
      continue
    }
    tokenStart := shimscanner.SkipTrivia(src, stmt.Pos())
    leading := tokenStart
    detached := false
    pinned := false
    headerComment := false
    if boundary <= tokenStart {
      comments, opaque := scanTriviaComments(src, boundary, tokenStart)
      attachedFrom := attachedCommentStart(src, comments, tokenStart)
      for _, comment := range comments[:attachedFrom] {
        if isStatementDirective(src[comment.start:comment.end], comment.block) {
          pinned = true
          break
        }
      }
      if i == 0 && fileHeader {
        leading = headerAttachedComment(src, comments[attachedFrom:], tokenStart)
        headerComment = attachedFrom < len(comments) && leading == tokenStart
      } else {
        if attachedFrom < len(comments) {
          leading = comments[attachedFrom].start
        }
        detached = opaque || attachedFrom > 0
      }
    }
    end := trailingCommentEnd(src, stmt.End(), shimscanner.SkipTrivia(src, stmt.End()))
    spans[i] = statementSpan{
      start: leading, tokenStart: tokenStart, end: end,
      detachedBefore: detached, pinned: pinned, headerComment: headerComment,
    }
    boundary = end
  }
  return spans
}

// triviaComment is one comment's byte range inside inter-statement trivia.
type triviaComment struct {
  start, end int
  block      bool
}

// scanTriviaComments lists the comments in src[from:to]. `opaque` reports a
// byte that is neither whitespace nor part of a comment.
func scanTriviaComments(src string, from, to int) ([]triviaComment, bool) {
  comments := []triviaComment{}
  opaque := false
  for j := from; j < to; {
    c := src[j]
    switch {
    case c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\f' || c == '\v':
      j++
    case strings.HasPrefix(src[j:to], "//") || (j == 0 && strings.HasPrefix(src[j:to], "#!")):
      k := commentLineEnd(src, j+2, to)
      comments = append(comments, triviaComment{start: j, end: k})
      j = k
    case strings.HasPrefix(src[j:to], "/*"):
      k := strings.Index(src[j+2:to], "*/")
      if k < 0 {
        return comments, true
      }
      end := j + 2 + k + 2
      comments = append(comments, triviaComment{start: j, end: end, block: true})
      j = end
    default:
      r, width := utf8.DecodeRuneInString(src[j:to])
      opaque = opaque || (!unicode.IsSpace(r) && r != '\ufeff')
      j += width
    }
  }
  return comments, opaque
}

// attachedCommentStart returns the index of the first comment in the run of
// comments directly above `tokenStart`: no blank line separates any of them
// from the next comment or from the statement. It returns len(comments) when
// no comment is attached.
func attachedCommentStart(src string, comments []triviaComment, tokenStart int) int {
  next := tokenStart
  for k := len(comments) - 1; k >= 0; k-- {
    if lineBreaks(src[comments[k].end:next]) > 1 {
      return k + 1
    }
    next = comments[k].start
  }
  return 0
}

// headerAttachedComment keeps header text outside the edit while including
// the first statement's JSDoc and source-level error suppressions.
func headerAttachedComment(src string, comments []triviaComment, tokenStart int) int {
  start := tokenStart
  for _, comment := range comments {
    text := src[comment.start:comment.end]
    if isStatementDirective(text, comment.block) ||
      (comment.block && strings.HasPrefix(text, "/**") && text != "/**/" && !isFileLevelJSDoc(text)) {
      if start == tokenStart {
        start = comment.start
      }
    } else if strings.HasPrefix(text, "///") || isFileLevelJSDoc(text) ||
      tsPragmaLineRegex.MatchString(text) {
      start = tokenStart
    }
  }
  return start
}

// isStatementDirective identifies compiler comments that suppress an error
// on a following line, even when written after the previous statement.
func isStatementDirective(text string, block bool) bool {
  if !strings.Contains(text, "@ts-") {
    return false
  }
  kind := shimast.KindSingleLineCommentTrivia
  if block {
    kind = shimast.KindMultiLineCommentTrivia
  }
  directive := findTsDirectiveInComment(kind, text)
  return directive != nil && (directive.directive == "ignore" || directive.directive == "expect-error")
}

// fileLevelJSDocTags are the JSDoc and TSDoc tags that describe a whole file
// rather than the declaration below the comment.
var fileLevelJSDocTags = []string{
  "@packageDocumentation", "@module", "@file", "@fileoverview", "@overview",
  "@license", "@preserve", "@copyright",
}

// isFileLevelJSDoc reports whether a JSDoc block carries a file-level tag.
func isFileLevelJSDoc(text string) bool {
  for _, tag := range fileLevelJSDocTags {
    if strings.Contains(text, tag) {
      return true
    }
  }
  return false
}

// trailingCommentEnd extends a statement end over comments that start on the
// same line, stopping at `limit`. A block comment that starts on the line is
// taken whole even when it spans lines.
func trailingCommentEnd(src string, end, limit int) int {
  out := end
  for j := end; j < limit; {
    c := src[j]
    switch {
    case c == ' ' || c == '\t':
      j++
    case strings.HasPrefix(src[j:limit], "//"):
      k := commentLineEnd(src, j+2, limit)
      if isStatementDirective(src[j:k], false) {
        return out
      }
      return k
    case strings.HasPrefix(src[j:limit], "/*"):
      k := strings.Index(src[j+2:limit], "*/")
      if k < 0 {
        return out
      }
      next := j + 2 + k + 2
      if isStatementDirective(src[j:next], true) {
        return out
      }
      j = next
      out = j
      if lineBreaks(src[end:j]) > 0 {
        return out
      }
    default:
      return out
    }
  }
  return out
}

func commentLineEnd(src string, pos, limit int) int {
  for pos < limit && sourceLineBreakSize(src, pos) == 0 {
    pos++
  }
  return pos
}

// lineBreaks counts ECMAScript line terminators, treating CRLF as one.
func lineBreaks(s string) int {
  n := 0
  for i := 0; i < len(s); {
    if size := sourceLineBreakSize(s, i); size > 0 {
      n++
      i += size
    } else {
      i++
    }
  }
  return n
}

// statementIndent returns the leading indentation of the line containing pos.
func statementIndent(file *shimast.SourceFile, pos int) string {
  src := file.Text()
  start := lineStartOffset(file, pos)
  end := start
  for end < pos && (src[end] == ' ' || src[end] == '\t') {
    end++
  }
  return src[start:end]
}

// canReplaceStatementTail guards the final boundary when sorting puts another
// statement next to the text immediately after the edited run.
func canReplaceStatementTail(src string, stmt *shimast.Node, span statementSpan, runEnd int) bool {
  next := shimscanner.SkipTrivia(src, runEnd)
  if next >= len(src) || src[next] == '}' {
    return next >= len(src) || span.end == stmt.End() || lineBreaks(src[runEnd:next]) > 0 ||
      !strings.Contains(src[stmt.End():span.end], "//")
  }
  if lineBreaks(src[runEnd:next]) == 0 {
    // Moving a trailing line comment here could swallow the next token.
    return span.end == stmt.End() && strings.HasSuffix(src[:stmt.End()], ";")
  }
  if strings.HasSuffix(src[:stmt.End()], ";") {
    return true
  }
  switch stmt.Kind {
  case shimast.KindVariableStatement, shimast.KindTypeAliasDeclaration:
    return !nextStatementHasASIHazard(src, runEnd)
  case shimast.KindFunctionDeclaration, shimast.KindModuleDeclaration:
    // One without a body would take the block below as its own.
    return src[next] != '{' || stmt.Body() != nil
  }
  return true
}

// statementRuns groups the indices of consecutive eligible statements into
// runs, breaking at an ineligible statement or a detached comment.
func statementRuns(spans []statementSpan, eligible func(int) bool) [][]int {
  runs := [][]int{}
  current := []int{}
  flush := func() {
    if len(current) > 0 {
      runs = append(runs, current)
    }
    current = []int{}
  }
  for i := range spans {
    if spans[i].pinned || !eligible(i) {
      flush()
      continue
    }
    if spans[i].detachedBefore {
      flush()
    }
    current = append(current, i)
  }
  flush()
  return runs
}
