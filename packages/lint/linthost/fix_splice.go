package linthost

import (
  "strings"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// spliceText returns `text` padded so that putting it over src[pos:end] keeps
// the tokens on both sides apart. `return!!x` without its cast is `return x`,
// never `returnx`. An empty text between two words becomes one space.
//
// Both offsets must be token boundaries outside a literal. Mirrors ESLint's
// canTokensBeAdjacent for the tokens a fix can produce.
func spliceText(src string, pos, end int, text string) string {
  before, _ := utf8.DecodeLastRuneInString(src[:pos])
  after, _ := utf8.DecodeRuneInString(src[end:])
  if text == "" {
    if tokensJoin(before, after) {
      return " "
    }
    return ""
  }
  first, _ := utf8.DecodeRuneInString(text)
  last, _ := utf8.DecodeLastRuneInString(text)
  if tokensJoin(before, first) {
    text = " " + text
  }
  if tokensJoin(last, after) {
    text += " "
  }
  return text
}

// tokensJoin reports whether two touching characters read as one token, as two
// words, two signs, or the slashes of a division and a regular expression do.
// The rune error an empty side decodes to joins nothing.
func tokensJoin(left, right rune) bool {
  if left == utf8.RuneError || right == utf8.RuneError {
    return false
  }
  switch left {
  case '+', '-', '/':
    return left == right
  }
  return shimscanner.IsIdentifierPart(left) && (shimscanner.IsIdentifierPart(right) || right == '\\')
}

// spliceChangesStatementStart reports whether putting `text` over the token at
// `pos`, where `node` begins, changes how the parser reads the statement that
// starts there. An operator such as `!` holds that place apart: without it a
// `(` continues the unterminated line before, and a `{` or `function` opens a
// block or a declaration.
func spliceChangesStatementStart(src string, node *shimast.Node, pos int, text string) bool {
  for current := node; current.Parent != nil; current = current.Parent {
    parent := current.Parent
    switch parent.Kind {
    case shimast.KindArrowFunction:
      return parent.AsArrowFunction().Body == current && text[0] == '{'
    case shimast.KindExportAssignment:
      return startsWithDeclarationWord(text)
    case shimast.KindExpressionStatement:
      if shimscanner.SkipTrivia(src, parent.Pos()) != pos {
        return false
      }
      if text[0] == '{' || startsWithDeclarationWord(text) {
        return true
      }
      return strings.IndexByte("([`+-/<", text[0]) >= 0 && followsOpenStatement(src, parent)
    }
    if shimscanner.SkipTrivia(src, parent.Pos()) != pos {
      return false
    }
  }
  return false
}

// startsWithDeclarationWord reports whether text begins with a word that opens
// a declaration where an expression statement or a default export may begin.
func startsWithDeclarationWord(text string) bool {
  end := 0
  for end < len(text) && isIdentifierPart(text[end]) {
    end++
  }
  switch text[:end] {
  case "function", "class", "let", "async", "interface", "abstract":
    return true
  }
  return false
}

// followsOpenStatement reports whether only a line break may separate the
// statement from the one before it. A closing brace counts, because it can end
// an object or a function expression as well as a block.
func followsOpenStatement(src string, statement *shimast.Node) bool {
  start := statement.Pos()
  if start <= 0 || !statement.Parent.CanHaveStatements() {
    return false
  }
  switch src[start-1] {
  case ';', ':':
    return false
  case '{':
    return false
  }
  return true
}
