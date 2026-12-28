// The text, the parts and the syntax tree of a regular expression literal, and
// the questions about a pattern that rules of several plugins ask.
package linthost

import (
  "strconv"
  "strings"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimscanner "github.com/microsoft/typescript-go/shim/scanner"
)

type regexpLiteralParts struct {
  // start is the literal's offset in the source file. Repairs are computed in
  // literal-relative coordinates and lifted onto the file through it.
  start   int
  raw     string
  pattern string
  flags   string
  parsed  *regexpParsed
}

// regexpParsed is the syntax tree of a literal, or no tree when the parser
// rejects the literal. The rules that visit the literal read one tree.
type regexpParsed struct {
  settled bool
  tree    *regexRegExpNode
}

// tree returns the syntax tree of the literal, which no rule may change, or nil
// when the parser rejects it.
func (parts regexpLiteralParts) tree() *regexRegExpNode {
  if parsed := parts.parsed; !parsed.settled {
    parsed.settled = true
    if tree, err := regexParseLiteral(parts.raw); err == nil {
      parsed.tree = tree
    }
  }
  return parts.parsed.tree
}

// patternOffset is where the pattern begins inside `raw`, past the opening `/`.
func (regexpLiteralParts) patternOffset() int { return 1 }

// flagsOffset is where the flag run begins inside `raw`, past the closing `/`.
func (parts regexpLiteralParts) flagsOffset() int { return len(parts.pattern) + 2 }

type regexpLiteralKey struct{}

// regexpLiteral is the literal a walk met last. The walk calls the rules of one
// literal in a row, so they all find it here.
type regexpLiteral struct {
  node  *shimast.Node
  parts regexpLiteralParts
  ok    bool
}

func parseRegexpLiteralParts(ctx *Context, node *shimast.Node) (regexpLiteralParts, bool) {
  if cached, ok := ctx.fileValue(regexpLiteralKey{}); ok {
    if literal := cached.(*regexpLiteral); literal.node == node {
      return literal.parts, literal.ok
    }
  }
  literal := &regexpLiteral{node: node}
  literal.parts, literal.ok = splitRegexpLiteral(ctx, node)
  ctx.setFileValue(regexpLiteralKey{}, literal)
  return literal.parts, literal.ok
}

func splitRegexpLiteral(ctx *Context, node *shimast.Node) (regexpLiteralParts, bool) {
  // `nodeText` and `tokenRange` skip the same leading trivia, so the text a
  // repair reasons about always begins at exactly `start` in the file.
  start, _ := tokenRange(ctx.File, node)
  raw := nodeText(ctx.File, node)
  pattern, flags, ended := cutRegexpLiteral(raw)
  if start < 0 || !ended {
    return regexpLiteralParts{}, false
  }
  return regexpLiteralParts{
    start:   start,
    raw:     raw,
    pattern: pattern,
    flags:   flags,
    parsed:  &regexpParsed{},
  }, true
}

// cutRegexpLiteral returns the pattern and the flags of the text of a regular
// expression literal, and false for one that has no end, whose author still
// types it.
func cutRegexpLiteral(raw string) (pattern, flags string, ended bool) {
  closing := strings.LastIndexByte(raw, '/')
  if closing <= 0 || raw[0] != '/' {
    return "", "", false
  }
  return raw[1:closing], raw[closing+1:], true
}

// regexpLiteralIsGlobal reports whether a regular expression literal has the
// flag `g`.
func regexpLiteralIsGlobal(file *shimast.SourceFile, node *shimast.Node) bool {
  _, flags, _ := cutRegexpLiteral(nodeText(file, node))
  return strings.Contains(flags, "g")
}

// regexpHasEmptyCharacterClass reports non-negated character classes whose
// parsed element list is empty. The compiler's regexp parser is the syntax
// authority; the structural walk runs only after that parser accepts the full
// literal, so malformed escapes, flags, and class-set expressions cannot
// create lint findings.
func regexpHasEmptyCharacterClass(parts regexpLiteralParts) bool {
  if !shimscanner.IsValidRegularExpressionLiteral(parts.raw) {
    return false
  }
  unicodeSets := strings.Contains(parts.flags, "v")
  depth := 0
  for i := 0; i < len(parts.pattern); i++ {
    switch parts.pattern[i] {
    case '\\':
      i++
    case '[':
      if depth != 0 && !unicodeSets {
        continue
      }
      depth++
      content := i + 1
      negated := content < len(parts.pattern) && parts.pattern[content] == '^'
      if negated {
        content++
      }
      if !negated && content < len(parts.pattern) && parts.pattern[content] == ']' {
        return true
      }
    case ']':
      if depth > 0 {
        depth--
      }
    }
  }
  return false
}

// regexContainsControl reports whether pattern contains a literal control
// character (U+0000–U+001F) or a \xNN, \uNNNN or, in Unicode mode, \u{N} escape
// of one. A tab written as \t is wanted; a raw one is not. An escape without its
// digits spells the letter, and a backslash before a raw character hides it.
func regexContainsControl(pattern, flags string) bool {
  unicodeMode := strings.ContainsAny(flags, "uv")
  isControl := func(digits string) bool {
    value, err := strconv.ParseUint(digits, 16, 32)
    return err == nil && value < 0x20
  }
  for i := 0; i < len(pattern); i++ {
    c := pattern[i]
    if c == '\\' && i+1 < len(pattern) {
      rest := pattern[i+2:]
      switch pattern[i+1] {
      case 'x':
        if len(rest) >= 2 && isControl(rest[:2]) {
          return true
        }
      case 'u':
        if len(rest) >= 4 && isControl(rest[:4]) {
          return true
        }
        if digits, _, closed := strings.Cut(rest, "}"); unicodeMode && closed && digits != "" && digits[0] == '{' && isControl(digits[1:]) {
          return true
        }
      }
      i++
      continue
    }
    if c < 0x20 {
      return true
    }
  }
  return false
}

// regexpTermsOf returns the terms the pattern matches one after the other. An
// alternation is one term.
func regexpTermsOf(pattern *regexRegExpNode) []regexNode {
  switch body := pattern.Body.(type) {
  case nil:
    return nil
  case *regexAlternativeNode:
    return body.Expressions
  default:
    return []regexNode{body}
  }
}

// regexpIsFixedText reports whether the terms are characters that stand for
// themselves, one at least.
func regexpIsFixedText(terms []regexNode) bool {
  for _, term := range terms {
    if character, ok := term.(*regexCharNode); !ok || character.Kind != "simple" {
      return false
    }
  }
  return len(terms) != 0
}
