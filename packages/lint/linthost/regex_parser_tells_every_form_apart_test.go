package linthost

import (
  "fmt"
  "strings"
  "testing"
)

// TestRegexParserTellsEveryFormApart verifies what the parser reads each form of
// a pattern as, and how it names each form it refuses.
//
// Fallbacks of the grammar look like the escape they replace: `\u+041` is one or
// more `u` before `041`, and was read as the escape of an `A` (#3760). A bound
// beyond the integers made a quantifier text. Most other fallbacks and refusals
// had no case.
//
//  1. Parse valid patterns, and require the kind and the code point of each
//     character, the bounds, names and numbers of the others, and the same text
//     when printed.
//  2. Parse invalid patterns, literals and flags, and require the exact message.
//
// @evidence contracts/testing.md#behavioral-verification The parser reads each pattern, and all nodes of its tree or its message are compared.
// @evidence contracts/testing.md#independent-expectations ECMAScript's pattern grammar with Annex B gives the meaning of each authored pattern.
// @evidence contracts/testing.md#distinguishing-cases Each escape stands beside the text that lacks a digit, a brace or a flag to be one.
// @evidence contracts/testing.md#execution-ownership Every row parses one string in the lint Go process, without a Program.
func TestRegexParserTellsEveryFormApart(t *testing.T) {
  for _, row := range []struct{ pattern, flags, want string }{
    {`\v\f\n\r\t`, "", `meta:U+000B meta:U+000C meta:U+000A meta:U+000D meta:U+0009`},
    {`.\d\b\B[\b\B]`, "", `meta:. meta:\d \b \B [ meta:\b simple:U+0042`},
    {`\x41\x4\xg`, "", `hex:U+0041 simple:U+0078 simple:U+0034 simple:U+0078 simple:U+0067`},
    {`\u0041\u004`, "", `unicode:U+0041 simple:U+0075 simple:U+0030 simple:U+0030 simple:U+0034`},
    {`\u+041`, "", `simple:U+0075 {1,} simple:U+0030 simple:U+0034 simple:U+0031`},
    {`\u-041`, "", `simple:U+0075 simple:U+002D simple:U+0030 simple:U+0034 simple:U+0031`},
    {`\u{2}`, "", `simple:U+0075 {2,2}`},
    {`\u{02}`, "u", `unicode:U+0002`},
    {`\u{1F680}\ud83d\ude80`, "u", `unicode:U+1F680 unicode:U+1F680`},
    {`\ud83d\u0041\ud83d`, "v", `unicode:U+D83D unicode:U+0041 unicode:U+D83D`},
    {`\ud83d\ude80`, "", `unicode:U+D83D unicode:U+DE80`},
    {`\ca\c1`, "", `control:\ca control:\c simple:U+0031`},
    {`\0\01\377\400\8`, "", `decimal:U+0000 oct:U+0001 oct:U+00FF oct:U+0020 simple:U+0030 decimal:\8`},
    {`\p\P`, "", `simple:U+0070 simple:U+0050`},
    {`\p{L}\P{Script=Greek}`, "u", `\p{L} \P{Script=Greek}`},

    {`(a)\1\2`, "", `(1 simple:U+0061 \1 oct:U+0002`},
    {`\k<a>(?<a>x)`, "", `\k<a> (1<a> simple:U+0078`},
    {`\k<a>`, "", `simple:U+006B simple:U+003C simple:U+0061 simple:U+003E`},
    {`(?<a>x)\k`, "", `(1<a> simple:U+0078 simple:U+006B`},
    {`(?<a>x)\k<a`, "", `(1<a> simple:U+0078 simple:U+006B simple:U+003C simple:U+0061`},
    {`(?<a>x)\k<b>`, "", `(1<a> simple:U+0078 simple:U+006B simple:U+003C simple:U+0062 simple:U+003E`},
    {`(?<\u0061_1>x)\k<a_1>`, "", `(1<a_1> simple:U+0078 \k<a_1>`},
    {`(?<\u{61}$é>x)`, "", `(1<a$é> simple:U+0078`},
    {`(?<\ud835\udc9c>x)(?<\ud835\udc9e>y)`, "", `(1<𝒜> simple:U+0078 (2<𝒞> simple:U+0079`},
    {`(?=a)(?!b)(?<=c)(?<!d)`, "", `(?= simple:U+0061 (?! simple:U+0062 (?<= simple:U+0063 (?<! simple:U+0064`},
    {`(?:a)(?i-s:b)()`, "", `(?: simple:U+0061 (?i-s: simple:U+0062 (1`},

    {`a{2}b{2,}?c{2,3}`, "", `simple:U+0061 {2,2} simple:U+0062 {2,}? simple:U+0063 {2,3}`},
    {`a*b+?c?`, "", `simple:U+0061 {0,} simple:U+0062 {1,}? simple:U+0063 {0,1}`},
    {`{,2}`, "", `simple:U+007B simple:U+002C simple:U+0032 simple:U+007D`},
    {`{2,x}`, "", `simple:U+007B simple:U+0032 simple:U+002C simple:U+0078 simple:U+007D`},
    {`a{2`, "", `simple:U+0061 simple:U+007B simple:U+0032`},

    {`[^]]`, "", `[^ simple:U+005D`},
    {`[a-c\d-z-]`, "", `[ - simple:U+0061 simple:U+0063 - meta:\d simple:U+007A simple:U+002D`},
    {`[\p{L}-a]`, "u", `[ \p{L} simple:U+002D simple:U+0061`},
    {`[a-c&]`, "v", `[ - simple:U+0061 simple:U+0063 simple:U+0026`},
    {`[[a]]`, "v", `set[[a]]`},
    {`[\]a--b]`, "v", `set[\]a--b]`},
    {`[a&&b]`, "v", `set[a&&b]`},
    {`[\q{ab}]`, "v", `set[\q{ab}]`},
    {`[[a](b)](c)\1`, "v", `set[[a](b)] (1 simple:U+0063 \1`},
  } {
    tree, err := regexParsePattern(row.pattern, row.flags, true)
    if err != nil {
      t.Errorf("/%s/%s: %v", row.pattern, row.flags, err)
      continue
    }
    if got := regexNodeList(tree); got != row.want {
      t.Errorf("/%s/%s is %s, want %s", row.pattern, row.flags, got, row.want)
    }
    if got := regexGeneratePattern(tree.Body); got != row.pattern {
      t.Errorf("/%s/%s prints as /%s/", row.pattern, row.flags, got)
    }
  }

  const ends = "unexpected end of input"
  for _, row := range []struct{ pattern, flags, want string }{
    {`a)`, "", `unexpected token ")" at index 1`},
    {`*a`, "", `unexpected token "*" at index 0`},
    {`a**`, "", `unexpected token "*" at index 2`},
    {`a|{2}`, "", `unexpected token "{2}" at index 2`},
    {`(?#a)`, "", `unexpected token "?" at index 1`},
    {`^*`, "", `unexpected quantifier after "^" at index 1`},
    {`(?!a)+`, "", `unexpected quantifier after "(?!a)" at index 5`},
    {`a{3,2}`, "", `quantifier range out of order at index 1`},
    {`a{4294967296}`, "", `quantifier bound too large at index 1`},
    {`a{1,99999999999999999999}`, "", `quantifier bound too large at index 1`},

    {`(`, "", ends},
    {`(?`, "", ends},
    {`(a|b`, "", ends},
    {`(?:a`, "", ends},
    {`(?=a`, "", ends},
    {`(?<=a`, "", ends},
    {`(?<n>a`, "", ends},
    {`(?<n`, "", ends},
    {`(?i:a`, "", ends},
    {`a\`, "", ends},
    {`[a`, "", ends},
    {`[a-\`, "", ends},
    {`[[a]`, "v", ends},
    {`\p{L`, "u", ends},

    {`(?<>a)`, "", `empty capture group name`},
    {`(?<\x>a)`, "", `invalid capture group name`},
    {`(?<\u00>a)`, "", `invalid capture group name`},
    {`(?<\u{}>a)`, "", `invalid capture group name`},
    {`(?<\u{61>a)`, "", `invalid capture group name`},
    {`(?<\u{110000}>a)`, "", `invalid capture group name`},
    {`(?<1>a)`, "", `invalid capture group name character "1"`},
    {`(?<a-b>x)`, "", `invalid capture group name character "-"`},
    {`(?<a>x)(?<\u0061>y)`, "", `duplicate capture group name "a"`},

    {`a\x4`, "u", `invalid hexadecimal escape at index 1`},
    {`\u{+41}`, "u", `invalid unicode escape at index 0`},
    {`a\e`, "u", `invalid identity escape "\\e" at index 1`},
    {`\p`, "u", `invalid unicode property escape at index 0`},
    {`\p{}`, "u", `invalid unicode property escape at index 0`},
    {`\p{a=b=c}`, "u", `invalid unicode property escape at index 0`},
    {`\P{a-b}`, "v", `invalid unicode property escape at index 0`},
    {`[b-a]`, "", `range b-a out of order in character class`},
    {`[a-\p{L}]`, "u", `invalid character class range at index 8`},

    {`a`, "gq", `invalid regular expression flag "q"`},
    {`a`, "gig", `duplicate regular expression flag "g"`},
    {`a`, "uv", `regular expression flags "u" and "v" cannot be combined`},
  } {
    if _, err := regexParsePattern(row.pattern, row.flags, true); err == nil || err.Error() != row.want {
      t.Errorf("/%s/%s: error %v, want %s", row.pattern, row.flags, err, row.want)
    }
  }

  for literal, want := range map[string]string{
    `a/`:     "not a regular expression literal",
    `/a`:     "unterminated regular expression literal",
    `/[/]\/`: "unterminated regular expression literal",
  } {
    if _, err := regexParseLiteral(literal); err == nil || err.Error() != want {
      t.Errorf("%s: error %v, want %s", literal, err, want)
    }
  }
  if tree, err := regexParseLiteral(`/[/]\//yigd`); err != nil || regexGenerate(tree) != `/[/]\//dgiy` {
    t.Errorf("a slash in a class or behind a backslash ends the literal: %v", err)
  }
  // The flags of a RegExp call are an argument that may be anything.
  if tree, err := regexParsePattern(`a`, "xg", false); err != nil || tree.Flags != "gx" {
    t.Errorf("unchecked flags become %v, %v, want gx", tree, err)
  }
}

// regexNodeList writes the nodes of a tree in the order of the pattern.
func regexNodeList(tree *regexRegExpNode) string {
  var nodes []string
  regexWalk(tree, func(node regexNode, _ *regexSlot) {
    switch n := node.(type) {
    case *regexCharNode:
      if n.codePointIsNaN() {
        nodes = append(nodes, n.Kind+":"+n.Value)
      } else {
        nodes = append(nodes, fmt.Sprintf("%s:U+%04X", n.Kind, n.CodePoint))
      }
    case *regexClassNode:
      nodes = append(nodes, map[bool]string{false: "[", true: "[^"}[n.Negative])
    case *regexClassRangeNode:
      nodes = append(nodes, "-")
    case *regexClassSetNode:
      nodes = append(nodes, "set"+n.Raw)
    case *regexGroupNode:
      switch {
      case !n.Capturing:
        nodes = append(nodes, "(?"+n.Modifiers+":")
      case n.Name != "":
        nodes = append(nodes, fmt.Sprintf("(%d<%s>", n.Number, n.Name))
      default:
        nodes = append(nodes, fmt.Sprintf("(%d", n.Number))
      }
    case *regexBackreferenceNode:
      if n.Kind == "number" {
        nodes = append(nodes, fmt.Sprintf("\\%d", n.Number))
      } else {
        nodes = append(nodes, "\\k<"+n.Reference+">")
      }
    case *regexAssertionNode:
      opening := map[string]string{"Lookahead": "(?", "Lookbehind": "(?<"}[n.Kind]
      switch {
      case opening == "":
        nodes = append(nodes, n.Kind)
      case n.Negative:
        nodes = append(nodes, opening+"!")
      default:
        nodes = append(nodes, opening+"=")
      }
    case *regexQuantifierNode:
      from, to, closed := regexExtractFromTo(n)
      text := fmt.Sprintf("{%d,", from)
      if closed {
        text += fmt.Sprint(to)
      }
      text += "}"
      if !n.Greedy {
        text += "?"
      }
      nodes = append(nodes, text)
    case *regexUnicodePropertyNode:
      nodes = append(nodes, regexGeneratePattern(n))
    }
  })
  return strings.Join(nodes, " ")
}
