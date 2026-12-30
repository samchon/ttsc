package linthost

import (
  "slices"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

// keywordGaps collects the blanks that Prettier writes differently beside the
// keywords of a node, and in front of the brace behind its head.
//
// The words between the children of a node are its keywords, and a name that is
// spelled like one is a child. So the walk over children and tokens decides every
// keyword in one place, and no statement has to be named for it.
//
// The gaps of operators, colons, commas and call arguments belong to
// normalizeSyntaxGaps, and the line of `else`, `catch`, `finally` and the `while`
// of a `do` to format/brace-continuation.
type keywordGaps struct {
  src   string
  edits []TextEdit
  // child is the bound step, so that the walk over a file allocates it once.
  child func(*shimast.Node) bool

  node *shimast.Node
  // body and other are the statements that node controls.
  body, other *shimast.Node
  // left ends at end. It is empty in front of the first token.
  left gapSide
  end  int
}

// gapSide is what stands beside a gap: a child of the node, or a token of its own.
type gapSide struct {
  node  *shimast.Node
  token string
}

func newKeywordGaps(src string) *keywordGaps {
  g := &keywordGaps{src: src}
  g.child = g.placeChild
  return g
}

// hasKeywordGaps reports the nodes whose own tokens include a keyword or the
// brace of a body.
func hasKeywordGaps(node *shimast.Node) bool {
  switch node.Kind {
  case shimast.KindIfStatement, shimast.KindForStatement, shimast.KindForInStatement, shimast.KindForOfStatement,
    shimast.KindWhileStatement, shimast.KindDoStatement, shimast.KindWithStatement, shimast.KindSwitchStatement,
    shimast.KindCaseClause, shimast.KindDefaultClause, shimast.KindTryStatement, shimast.KindCatchClause,
    shimast.KindReturnStatement, shimast.KindThrowStatement, shimast.KindBreakStatement, shimast.KindContinueStatement,
    shimast.KindDebuggerStatement, shimast.KindLabeledStatement, shimast.KindVariableDeclarationList,
    shimast.KindFunctionDeclaration, shimast.KindFunctionExpression, shimast.KindMethodDeclaration,
    shimast.KindMethodSignature, shimast.KindConstructor, shimast.KindGetAccessor, shimast.KindSetAccessor,
    shimast.KindConstructSignature, shimast.KindConstructorType, shimast.KindClassStaticBlockDeclaration,
    shimast.KindClassDeclaration, shimast.KindClassExpression, shimast.KindInterfaceDeclaration,
    shimast.KindHeritageClause, shimast.KindEnumDeclaration, shimast.KindModuleDeclaration, shimast.KindTypeAliasDeclaration,
    shimast.KindImportDeclaration, shimast.KindImportEqualsDeclaration, shimast.KindImportClause,
    shimast.KindNamespaceImport, shimast.KindImportSpecifier, shimast.KindImportAttributes,
    shimast.KindExportDeclaration, shimast.KindExportAssignment, shimast.KindNamespaceExport,
    shimast.KindExportSpecifier, shimast.KindNamespaceExportDeclaration,
    shimast.KindNewExpression, shimast.KindTypeOfExpression, shimast.KindVoidExpression, shimast.KindDeleteExpression,
    shimast.KindAwaitExpression, shimast.KindYieldExpression,
    shimast.KindTypeOperator, shimast.KindTypeQuery, shimast.KindInferType, shimast.KindTypePredicate,
    shimast.KindConditionalType, shimast.KindTypeParameter, shimast.KindMappedType:
    return true
  case shimast.KindAsExpression, shimast.KindSatisfiesExpression:
    return !isJSDocCast(node)
  case shimast.KindVariableStatement, shimast.KindArrowFunction, shimast.KindParameter,
    shimast.KindPropertyDeclaration, shimast.KindPropertySignature, shimast.KindIndexSignature:
    return node.Modifiers() != nil
  }
  return false
}

// visit collects the gaps of node, without those of its children.
func (g *keywordGaps) visit(node *shimast.Node) {
  if !hasKeywordGaps(node) {
    return
  }
  g.node, g.left, g.end = node, gapSide{}, node.Pos()
  g.body, g.other = controlledBodies(node)
  if node.Kind == shimast.KindLabeledStatement {
    g.body = node.AsLabeledStatement().Statement
  }
  node.ForEachChild(g.child)
  g.placeTokens(node.End())
}

func (g *keywordGaps) placeChild(child *shimast.Node) bool {
  // A cast of a JSDoc comment holds an expression that the code spells.
  if isJSDocGraft(child) && !isJSDocCast(child) || child.Pos() < g.end || child.End() <= child.Pos() {
    return false
  }
  g.placeTokens(child.Pos())
  g.place(shimscanner.SkipTrivia(g.src, child.Pos()), child.End(), gapSide{node: child})
  return false
}

// placeTokens steps over the node's own tokens up to a place.
func (g *keywordGaps) placeTokens(to int) {
  for {
    start := shimscanner.SkipTrivia(g.src, g.end)
    if start >= to {
      return
    }
    end := start + 1
    if isIdentifierPart(g.src[start]) {
      for end < to && isIdentifierPart(g.src[end]) {
        end++
      }
    }
    g.place(start, end, gapSide{token: g.src[start:end]})
  }
}

// place compares the gap in front of the next side with what Prettier writes. A
// comment or a line break in it stays.
func (g *keywordGaps) place(start, end int, right gapSide) {
  if g.left != (gapSide{}) {
    gap := g.src[g.end:start]
    if want, known := g.between(right); known && gap != want && isIndentation(gap) {
      g.edits = append(g.edits, TextEdit{Pos: g.end, End: start, Text: want})
    }
  }
  g.left, g.end = right, end
}

// between returns the text of the gap in front of right, or false for a gap that
// this walk does not own.
func (g *keywordGaps) between(right gapSide) (string, bool) {
  kind := g.node.Kind
  if right.node != nil && (right.node == g.body || right.node == g.other) {
    if right.node.Kind == shimast.KindEmptyStatement {
      return "", true
    }
    return " ", true
  }
  if g.isKeyword(g.left) {
    return g.behindKeyword(right)
  }
  star := g.left.node != nil && g.left.node.Kind == shimast.KindAsteriskToken
  switch {
  case right.token == "{":
    return " ", true
  case right.node != nil && opensBehindHead(right.node.Kind):
    // The arrow in front of a body and the statements of a clause have owners.
    return " ", kind != shimast.KindArrowFunction && (g.left.node == nil || kind != shimast.KindCaseClause && kind != shimast.KindDefaultClause)
  case isKeywordText(right.token):
    switch kind {
    case shimast.KindIfStatement, shimast.KindDoStatement, shimast.KindTryStatement:
      return "", false // format/brace-continuation places it.
    }
    return " ", g.left.token == "*" || g.left.node != nil && !standsBesideWord(g.left.node.Kind)
  case right.token == ":" && (kind == shimast.KindCaseClause || kind == shimast.KindLabeledStatement):
    return "", true
  case right.token == "(" || right.token == "<":
    if star && g.node.Name() == nil {
      return " ", true
    }
    head := g.node.FunctionLikeData() != nil || kind == shimast.KindClassDeclaration || kind == shimast.KindClassExpression ||
      kind == shimast.KindInterfaceDeclaration || kind == shimast.KindTypeAliasDeclaration
    return "", head && (g.left.node != nil || g.left.token == ">")
  case star:
    if kind == shimast.KindMethodDeclaration {
      return "", true
    }
    return " ", true
  case kind == shimast.KindImportEqualsDeclaration || kind == shimast.KindExportAssignment:
    return " ", right.token == "=" || g.left.token == "="
  case kind == shimast.KindConditionalType:
    return " ", right.token != "" || g.left.token != ""
  }
  return "", false
}

// behindKeyword returns the gap between a keyword and right.
func (g *keywordGaps) behindKeyword(right gapSide) (string, bool) {
  switch {
  case right.node != nil:
    if right.node.Kind == shimast.KindAsteriskToken && g.left.node == nil {
      return "", true // `function*` and `yield*`
    }
    return " ", true
  case right.token == "(" || right.token == "<":
    if g.left.token == "constructor" || g.left.token == "class" {
      return "", true // `constructor(` and `class<T>`
    }
    return " ", true
  case right.token == ";" || right.token == ":":
    return "", true // `return;` and `default:`
  }
  return " ", isKeywordText(right.token) || right.token == "{" || right.token == "[" || right.token == "*" || right.token == "="
}

// isKeyword reports whether side is a keyword. The parser keeps some of them as
// children: modifiers, the `await` of a loop, and the words of a type.
func (g *keywordGaps) isKeyword(side gapSide) bool {
  if side.node == nil {
    return isKeywordText(side.token)
  }
  switch side.node.Kind {
  case shimast.KindDecorator:
    return false
  case shimast.KindAwaitKeyword, shimast.KindReadonlyKeyword, shimast.KindAssertsKeyword:
    return true
  }
  modifiers := g.node.Modifiers()
  return modifiers != nil && slices.Contains(modifiers.Nodes, side.node)
}

func isKeywordText(token string) bool {
  return token != "" && isIdentifierPart(token[0])
}

// opensBehindHead reports the children that stand behind the head of their
// parent, one blank away.
func opensBehindHead(kind shimast.Kind) bool {
  switch kind {
  case shimast.KindBlock, shimast.KindModuleBlock, shimast.KindCaseBlock,
    shimast.KindHeritageClause, shimast.KindImportAttributes:
    return true
  }
  return false
}

// standsBesideWord reports the children in front of a word that keep their gap:
// a decorator may stand on a line of its own, and the sign of a mapped type
// touches its `readonly`.
func standsBesideWord(kind shimast.Kind) bool {
  return kind == shimast.KindDecorator || kind == shimast.KindPlusToken || kind == shimast.KindMinusToken
}
