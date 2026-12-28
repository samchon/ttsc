package linthost

import (
  "cmp"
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

// lineBreakOf returns the line break that a fix writes into source: the first
// one it has, or `\n` in a text of one line.
func lineBreakOf(source string) string {
  return cmp.Or(unicornTemplateIndentFirstEOL(source), "\n")
}

// replaceExpression returns the edit that puts `text` over src[pos:end], from
// the first token of the expression `node` on. An empty text removes the
// operator there and leaves its operand. The answer is false where the parser
// would read the result as something else, and the rule then reports alone.
//
// WARNING (samchon/ttsc#2372): build every fix here that lets source text of
// the user begin an expression. Rules that had to ask for the check themselves
// forgot it. The report methods cannot ask it for them: a `{` in an edit can
// just as well be a block that the rule wants. A format rule that opens a
// parenthesis uses `leadingParenthesis`, which can also write the `;`.
func replaceExpression(src string, node *shimast.Node, pos, end int, text string) (TextEdit, bool) {
  read := text
  if read == "" {
    read = src[end:node.End()]
  }
  if changesStatementStart(src, node, pos, read) {
    return TextEdit{}, false
  }
  return TextEdit{Pos: pos, End: end, Text: spliceText(src, pos, end, text)}, true
}

// changesStatementStart reports whether the parser reads something else than
// an expression in the same place once `node`, which begins at `pos`, begins
// with `text`. An operator such as `!` holds that place apart: without it a `(`
// continues the unterminated line before, and a `{` or `function` opens a block
// or a declaration. A line break at the front ends a `return` before its value.
func changesStatementStart(src string, node *shimast.Node, pos int, text string) bool {
  token := shimscanner.SkipTrivia(text, 0)
  if token >= len(text) {
    return false
  }
  breaks := hasLineBreak(text[:token])
  text = text[token:]
  for current := node; current.Parent != nil; current = current.Parent {
    parent := current.Parent
    switch parent.Kind {
    case shimast.KindReturnStatement, shimast.KindThrowStatement:
      return breaks
    case shimast.KindYieldExpression:
      return breaks && parent.AsYieldExpression().AsteriskToken == nil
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
