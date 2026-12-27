package linthost

import (
  "strings"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// regexpNoMisleadingUnicodeCharacter reports a visible character that an
// expression takes apart: a class matches each part of it alone, and a
// quantifier behind it repeats the last part only. Such a character has several
// code points, or one that is two code units without the `u` or `v` flag.
//
// Like the original it reads the characters as they are written, so an escape
// such as `\u{1f44d}` is no visible character. The core rule
// `no-misleading-character-class` judges escapes too, and classes only.
// https://ota-meshi.github.io/eslint-plugin-regexp/rules/no-misleading-unicode-character.html
type regexpNoMisleadingUnicodeCharacter struct{}

func (regexpNoMisleadingUnicodeCharacter) Name() string {
  return "regexp/no-misleading-unicode-character"
}
func (regexpNoMisleadingUnicodeCharacter) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindRegularExpressionLiteral}
}
func (regexpNoMisleadingUnicodeCharacter) Check(ctx *Context, node *shimast.Node) {
  parts, ok := parseRegexpLiteralParts(ctx, node)
  if !ok || strings.IndexFunc(parts.pattern, func(r rune) bool { return r >= utf8.RuneSelf }) < 0 {
    return
  }
  if classSplitsVisibleCharacter(parts.pattern, parts.flags) {
    ctx.Report(node, "Unexpected misleading Unicode character in character class.")
  }
  if quantifierSplitsVisibleCharacter(parts) {
    ctx.Report(node, "Unexpected quantifier behind a misleading Unicode character. It repeats the last part of the character only.")
  }
}

// visibleCharacters follows text to the grapheme cluster that ends it.
type visibleCharacters struct {
  segmenter graphemeSegmenter
  runes     int
  last      rune
}

func (v *visibleCharacters) add(character rune) {
  properties := graphemeProperties(character)
  if v.segmenter.hasBoundaryBefore(properties) {
    v.runes = 0
  }
  v.segmenter.consume(properties)
  v.runes++
  v.last = character
}

// splits reports whether an expression with these flags takes the cluster apart.
func (v *visibleCharacters) splits(flags string) bool {
  return v.runes > 1 || v.runes == 1 && v.last > 0xFFFF && !strings.ContainsAny(flags, "uv")
}

// classSplitsVisibleCharacter reads the text of every class. A `\q{…}` of the
// `v` flag holds whole strings and is left out.
func classSplitsVisibleCharacter(pattern, flags string) bool {
  sets := strings.Contains(flags, "v")
  depth, escaped := 0, false
  var seen visibleCharacters
  for i := 0; i < len(pattern); {
    character, size := utf8.DecodeRuneInString(pattern[i:])
    if sets && depth > 0 && !escaped && strings.HasPrefix(pattern[i:], `\q{`) {
      if end := strings.IndexByte(pattern[i:], '}'); end >= 0 {
        i += end + 1
        seen = visibleCharacters{}
        continue
      }
    }
    i += size
    opens := character == '[' && !escaped && (depth == 0 || sets)
    if character == ']' && !escaped && depth > 0 {
      depth--
      seen = visibleCharacters{}
      continue
    }
    escaped = character == '\\' && !escaped
    switch {
    case opens:
      depth++
      seen = visibleCharacters{}
      if strings.HasPrefix(pattern[i:], "^") {
        i++
      }
    case depth > 0:
      seen.add(character)
      if seen.splits(flags) {
        return true
      }
    }
  }
  return false
}

// quantifierSplitsVisibleCharacter reads the characters in front of every
// quantifier that repeats a single one.
func quantifierSplitsVisibleCharacter(parts regexpLiteralParts) bool {
  tree := parts.tree()
  if tree == nil {
    return false
  }
  found := false
  regexWalk(tree, func(node regexNode, slot *regexSlot) {
    repetition, ok := node.(*regexRepetitionNode)
    if !ok || found {
      return
    }
    quantified, ok := repetition.Expression.(*regexCharNode)
    if !ok || quantified.Kind != "simple" {
      return
    }
    var before []regexNode
    if slot.list != nil {
      before = (*slot.list)[:slot.index]
    }
    start := len(before)
    for start > 0 {
      if character, ok := before[start-1].(*regexCharNode); !ok || character.Kind != "simple" {
        break
      }
      start--
    }
    var seen visibleCharacters
    for _, character := range append(before[start:len(before):len(before)], regexNode(quantified)) {
      for _, r := range character.(*regexCharNode).Value {
        seen.add(r)
      }
    }
    found = seen.splits(parts.flags)
  })
  return found
}
