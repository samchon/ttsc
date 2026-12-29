package linthost

import (
  "strings"
  "unicode/utf8"

  shimast "github.com/microsoft/typescript-go/shim/ast"
)

// noUselessEscape: flag backslashes that escape characters which do not
// require escaping. Inside string/template literals the meaningful
// escapes are limited to a fixed set; everywhere else the backslash is
// noise from a copy/paste accident or a confused author. ESLint
// canonical: https://eslint.org/docs/latest/rules/no-useless-escape
//
// The rule is `eslint:recommended` and ships a one-byte autofix that
// deletes the redundant backslash. We mirror that fixer when the byte
// after the backslash is ASCII; multi-byte UTF-8 sequences are left
// detection-only because byte-deletion in the middle of a code point
// would corrupt the file.
type noUselessEscape struct{}

func (noUselessEscape) Name() string { return "no-useless-escape" }
func (noUselessEscape) Visits() []shimast.Kind {
  return []shimast.Kind{
    shimast.KindStringLiteral,
    shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTemplateHead,
    shimast.KindTemplateMiddle,
    shimast.KindTemplateTail,
    shimast.KindRegularExpressionLiteral,
  }
}
func (noUselessEscape) Check(ctx *Context, node *shimast.Node) {
  if ctx.File == nil {
    return
  }
  // Tagged templates expose the raw bytes of the template to the tag
  // function (`String.raw`, `dedent`, `gql`, `css`, …), so a backslash
  // that looks redundant to the JS lexer is meaningful at the tag
  // boundary. ESLint canonical skips a tagged template's own quasis, but a
  // literal merely nested inside a tag's substitution is not itself tagged
  // and stays checked — so this consults the literal's OWN enclosing
  // template, not any ancestor tag.
  if isTaggedTemplateElement(node) {
    return
  }
  // A JSX attribute string has no escapes: its backslash is a character of the
  // value, so `pattern="\d+"` without it is another pattern.
  if node.Parent != nil && node.Parent.Kind == shimast.KindJsxAttribute {
    return
  }
  // tsgo's `node.Pos()` points at the start of leading trivia; the regex
  // scanner relies on `raw[0] == '/'`, so we have to anchor on the
  // post-trivia token start. String/template scans tolerate leading
  // trivia bytes by accident, but using `tokenRange` for every branch
  // keeps reported offsets aligned with the actual literal.
  pos, end := tokenRange(ctx.File, node)
  if pos < 0 || pos >= end {
    return
  }
  raw := ctx.File.Text()[pos:end]
  // Determine quote/scan delimiters based on node kind so the
  // single-char escape whitelist matches ESLint per-context.
  switch node.Kind {
  case shimast.KindStringLiteral:
    // A directive is compared as it is written, so `"use \strict"` without its
    // backslash would start strict mode.
    directive := noUnusedExpressionsIsDirective(node.Parent, false)
    reportStringEscapes(ctx, raw, pos, stringValidEscapes, false, !directive)
  case shimast.KindNoSubstitutionTemplateLiteral,
    shimast.KindTemplateHead,
    shimast.KindTemplateMiddle,
    shimast.KindTemplateTail:
    reportStringEscapes(ctx, raw, pos, templateValidEscapes, true, true)
  case shimast.KindRegularExpressionLiteral:
    reportRegexEscapes(ctx, raw, pos)
  }
}

// stringValidEscapes lists the escape targets valid in every string and template
// literal. The enclosing delimiter is added per literal in reportStringEscapes:
// the other quote kind and `$` are redundant, and `{` is valid only right after
// `$`, matching ESLint's no-useless-escape.
const stringValidEscapes = "\\bfnrtv0xu\n\r"
const templateValidEscapes = stringValidEscapes

// regexNonClassValidEscapes covers characters that are meaningful when
// preceded by `\` outside a character class — every regex meta-char plus
// the line terminators. A `-` is ordinary there, since it spans a range only
// in a class. Inside a `[...]` most of these characters lose their
// special meaning (`.`, `*`, `+`, `?`, `(`, `)`, `{`, `}`, `|`, `$`,
// `/` are all literal in a class), so the in-class allowlist is narrower:
// backslash, the class-delimiting `]`, the range operator `-`, and `^`
// (which would otherwise turn the class into a negation if the escape
// were stripped). reportRegexEscapes judges the last two by their position.
// Standard shorthand escapes (`\d`, `\w`, …) and the
// Unicode/hex/control escapes are handled separately in
// `isUselessRegexEscape` and apply in both contexts.
const regexNonClassValidEscapes = "^$\\.*+?()[]{}|/\n\r"
const regexClassValidEscapes = "\\]-^\n\r"

// regexClassSetValidEscapes is the in-class allowlist for a `v`-flag
// (unicodeSets) regex. There the ClassSetSyntaxCharacters `( ) [ ] { } / | -`
// stay meaningful inside `[...]`, so a backslash before them is load-bearing:
// stripping it (e.g. `/[\(]/v` → `/[(]/v`) turns valid source into a
// `SyntaxError: Invalid character in character class`. Mirrors ESLint's
// REGEX_CLASSSET_CHARACTER_ESCAPES; its `q` (from `\q{…}`) is handled with the
// other shorthand letters in `isUselessRegexEscape`. `]` and `-` already sit
// in the base set above.
const regexClassSetValidEscapes = regexClassValidEscapes + "()[{}|/"

// reportStringEscapes walks the raw source bytes of a string or template
// literal and reports each backslash whose following character is not in
// `whitelist`. `base` is the source offset of `raw[0]` so reported ranges
// translate to absolute file positions. The function issues an autofix
// (delete the backslash) for ASCII escapes; multi-byte sequences are
// reported without a fix to avoid corrupting UTF-8.
//
// `isTemplate` is true for `NoSubstitutionTemplateLiteral` and
// `TemplateHead`/`Middle`/`Tail` payloads. Inside a template, `\${` escapes
// the interpolation opener: stripping the backslash from `\${expr}` would
// either turn the literal text into an interpolation (corrupting the
// program) or — when the surrounding template already contains a real
// `${expr}` — produce TS syntax that no longer parses. The explicit guard
// here pins that exception so future tightening of `templateValidEscapes`
// cannot regress the corruption.
//
// `fixable` is false for a literal whose spelling itself has a meaning.
func reportStringEscapes(ctx *Context, raw string, base int, whitelist string, isTemplate, fixable bool) {
  if len(raw) < 2 {
    return
  }
  // Strip the enclosing quotes; first and last bytes are quote / backtick / `${` / `}`.
  // For TemplateHead/Middle/Tail the head/tail use backtick + `${`, but
  // every quoted form starts with one ASCII byte and ends with one or
  // two ASCII bytes — neither contains a meaningful backslash, so just
  // skip the first byte and stop one byte before the end.
  startSkip := 1
  endSkip := 1
  if raw[len(raw)-2] == '$' && raw[len(raw)-1] == '{' {
    endSkip = 2
  }
  for i := startSkip; i < len(raw)-endSkip; i++ {
    if raw[i] != '\\' {
      continue
    }
    if i+1 >= len(raw)-endSkip {
      return
    }
    next := raw[i+1]
    // Template-literal exception: `\${` escapes the interpolation
    // opener. Without the backslash the next two bytes would either
    // start an interpolation or trigger a parse error, so the escape is
    // load-bearing even though `\$` looks redundant in isolation.
    if isTemplate && next == '$' && i+2 < len(raw) && raw[i+2] == '{' {
      i++ // consume the `$` so the `{` is not re-examined as a fresh char.
      continue
    }
    if isTemplate && next == '{' && i > startSkip && raw[i-1] == '$' {
      continue // `$\{` keeps the brace from opening an interpolation.
    }
    if strings.HasPrefix(raw[i+1:], " ") || strings.HasPrefix(raw[i+1:], " ") {
      i += 3 // a Unicode line separator escape is a line continuation.
      continue
    }
    delimiter := byte('`')
    if !isTemplate {
      delimiter = raw[0]
    }
    if next != delimiter && isUselessStringEscape(next, whitelist) {
      message := uselessEscapeMessage(raw[i+1:])
      // Only emit a fix when both surrounding bytes are plain ASCII so
      // deleting one byte cannot corrupt a multi-byte sequence.
      if fixable && next < 0x80 {
        ctx.ReportRangeFix(
          base+i,
          base+i+1,
          message,
          TextEdit{Pos: base + i, End: base + i + 1, Text: ""},
        )
      } else {
        ctx.ReportRange(base+i, base+i+1, message)
      }
    }
    i++ // skip the escaped char so `\\\\` doesn't double-report.
  }
}

// reportRegexEscapes walks the pattern body of a regex literal and reports
// backslashes that escape non-special characters. `base` is the source offset
// of `raw[0]`. Character-class context (`[…]`) widens the legal set slightly,
// and the trailing `v` (unicodeSets) flag widens it further because more
// punctuation is meaningful inside a class in that mode.
func reportRegexEscapes(ctx *Context, raw string, base int) {
  body, flags, ended := cutRegexpLiteral(raw)
  if !ended {
    return
  }
  // The `v` (unicodeSets) flag promotes the ClassSetSyntaxCharacters to
  // meaningful members of a character class, so their escapes must be preserved
  // there; deleting one corrupts the source. Mirrors ESLint selecting
  // REGEX_CLASSSET_CHARACTER_ESCAPES over REGEX_GENERAL_ESCAPES on that flag.
  unicodeSets := strings.IndexByte(flags, 'v') >= 0
  // Classes nest under `v` alone. Elsewhere `[` inside a class is a character.
  classDepth, classStart := 0, 0
  for i := 0; i < len(body); i++ {
    ch := body[i]
    if ch == '[' && (classDepth == 0 || unicodeSets) {
      classDepth++
      classStart = i + 1
      continue
    }
    if ch == ']' && classDepth > 0 {
      classDepth--
      continue
    }
    if ch != '\\' || i+1 >= len(body) {
      continue
    }
    next := body[i+1]
    inClass := classDepth > 0
    if inClass && unicodeSets && regexEscapeSplitsDoublePunctuator(body, i, classStart) {
      i++
      continue
    }
    useless := isUselessRegexEscape(next, inClass, unicodeSets)
    if inClass {
      // `^` negates a class only as its first character, and `-` spans a range
      // only between two others. A `v`-flag class reserves `-` everywhere.
      switch next {
      case '^':
        useless = i != classStart
      case '-':
        useless = !unicodeSets && (i == classStart || i+2 < len(body) && body[i+2] == ']')
      }
    }
    if useless {
      // base + 1 (for the leading `/`) + i is the byte offset of the
      // backslash in the source.
      pos := base + 1 + i
      message := uselessEscapeMessage(body[i+1:])
      if next < 0x80 && !regexEscapeEndsEscape(body, i) && (inClass || !regexEscapeSplitsQuantifier(body, i)) {
        ctx.ReportRangeFix(
          pos,
          pos+1,
          message,
          TextEdit{Pos: pos, End: pos + 1, Text: ""},
        )
      } else {
        ctx.ReportRange(pos, pos+1, message)
      }
    }
    i++ // consume the escaped character.
  }
}

// regexEscapeSplitsDoublePunctuator reports whether the backslash at `at` keeps
// two equal punctuators of a `v`-flag class apart. The pair is reserved syntax
// (ClassSetReservedDoublePunctuator), so `/[\&&]/v` needs the escape while
// `/[\&]/v` does not. The `^` that negates the class, the first character behind
// `classStart`, pairs with nothing. Mirrors the neighbor check of ESLint's
// no-useless-escape.
func regexEscapeSplitsDoublePunctuator(body string, at, classStart int) bool {
  escaped := body[at+1]
  if strings.IndexByte("&!#$%*+,.:;<=>?@^`~", escaped) < 0 {
    return false
  }
  negation := escaped == '^' && at-1 == classStart
  return at > 0 && body[at-1] == escaped && !negation || at+2 < len(body) && body[at+2] == escaped
}

// regexEscapeEndsEscape reports whether the backslash at `at` ends an unfinished
// `\x`, `\u` or `\c` before it. Without it the freed character can complete that
// escape: `/\x4\a/` matches `x4a` and `/\x4a/` matches `J`. Such an escape is
// reported and never deleted, so no other deletion can join the same digits.
func regexEscapeEndsEscape(body string, at int) bool {
  freed := rune(body[at+1])
  for i := at - 1; i > 0 && i >= at-4; i-- {
    if regexBackslashEscapes(body, i-1) {
      switch digits := at - 1 - i; body[i] {
      case 'c':
        // A class also takes `_` here, as in `/[\c_]/`.
        return digits == 0 && (isASCIILetter(freed) || freed == '_')
      case 'x':
        return digits < 2 && isHexDigit(freed)
      case 'u':
        return isHexDigit(freed)
      }
      return false
    }
    if !isHexDigit(rune(body[i])) {
      return false
    }
  }
  return false
}

// regexBackslashEscapes reports whether the character at `at` is a backslash
// that is not itself escaped.
func regexBackslashEscapes(body string, at int) bool {
  start := at
  for start >= 0 && body[start] == '\\' {
    start--
  }
  return (at-start)%2 == 1
}

// regexEscapeSplitsQuantifier reports whether the backslash at `at` is the only
// thing that keeps `{1\,2}` text. Without it the braces become a quantifier, so
// the escape is reported and never deleted.
func regexEscapeSplitsQuantifier(body string, at int) bool {
  if body[at+1] != ',' {
    return false
  }
  digits := at
  for digits > 0 && body[digits-1] >= '0' && body[digits-1] <= '9' {
    digits--
  }
  if digits == at || digits == 0 || body[digits-1] != '{' {
    return false
  }
  end := at + 2
  for end < len(body) && body[end] >= '0' && body[end] <= '9' {
    end++
  }
  return end < len(body) && body[end] == '}'
}

// uselessEscapeMessage renders the diagnostic for one redundant backslash.
// `rest` is the raw source starting at the escaped character, of which only
// the leading UTF-8 rune is named. Decoding is required because the escape
// target may be multi-byte: converting the lone lead byte would reinterpret it
// as the code point of the same numeric value, so `\你` (lead byte 0xE4) would
// accuse `ä` (U+00E4). ESLint canonical names the whole code point as well.
// A byte that is not valid UTF-8 decodes to U+FFFD, which keeps the message
// itself well-formed.
func uselessEscapeMessage(rest string) string {
  escaped, _ := utf8.DecodeRuneInString(rest)
  return "Unnecessary escape character: \\" + string(escaped) + "."
}

// isUselessStringEscape reports whether a backslash before `ch` is redundant
// inside a string or template literal. The `whitelist` contains the characters
// that are valid escape targets for the specific literal kind (string vs template).
func isUselessStringEscape(ch byte, whitelist string) bool {
  // Whitespace + control chars are escape sequences too.
  if ch < 0x20 {
    return false
  }
  if strings.IndexByte(whitelist, ch) >= 0 {
    return false
  }
  // Digits 1-9 are octal-shaped (`no-octal-escape` owns those; `0` is in
  // the whitelist). Deleting the backslash of `\1`…`\7` changes the cooked
  // string value, and upstream ESLint skips backslash-digit entirely, so
  // `\8`/`\9` are exempt too for oracle parity.
  if ch >= '1' && ch <= '9' {
    return false
  }
  // ASCII letters that aren't in the whitelist are user-error escapes
  // like `\a`, `\m`. Punctuation that isn't in the whitelist (e.g., `\.`)
  // is also redundant.
  return true
}

// isUselessRegexEscape reports whether a backslash before `ch` is redundant
// in a regex pattern. `inClass` is true when the escape occurs inside a `[…]`
// character class, which narrows the set of meaningful meta-char escapes:
// most regex meta-chars (`.`, `*`, `+`, `?`, `(`, `)`, `{`, `}`, `|`, `^`,
// `$`, `/`) are literal inside a class, so escaping them there is noise.
// `unicodeSets` is true for a `v`-flag regex, where the ClassSetSyntaxCharacters
// regain meaning inside a class and their escapes are therefore required.
func isUselessRegexEscape(ch byte, inClass, unicodeSets bool) bool {
  if ch < 0x20 {
    return false
  }
  if inClass {
    classEscapes := regexClassValidEscapes
    if unicodeSets {
      classEscapes = regexClassSetValidEscapes
    }
    if strings.IndexByte(classEscapes, ch) >= 0 {
      return false
    }
  } else if strings.IndexByte(regexNonClassValidEscapes, ch) >= 0 {
    return false
  }
  // Common regex shorthand: \d \D \w \W \s \S \b \f \n \r \t \v \0 \x \u \c \p \P,
  // plus decimal back-references \1..\9. `\B` (non-word-boundary) and `\k<name>`
  // (named backref) are only meaningful outside a character class; `\q{...}` is
  // a string disjunction in a class of a `v`-flag regex alone.
  switch ch {
  case 'd', 'D', 'w', 'W', 's', 'S', 'b', 'f', 'n', 'r', 't', 'v', '0',
    'x', 'u', 'c', 'p', 'P',
    '1', '2', '3', '4', '5', '6', '7', '8', '9':
    return false
  }
  if !inClass {
    switch ch {
    case 'B', 'k':
      return false
    }
  } else if ch == 'q' {
    return !unicodeSets
  }
  return true
}

// regexpNoUselessEscapeAlias gives the half of no-useless-escape about regular
// expressions the name that eslint-plugin-regexp has for it.
type regexpNoUselessEscapeAlias struct{}

func (regexpNoUselessEscapeAlias) Name() string { return "regexp/no-useless-escape" }
func (regexpNoUselessEscapeAlias) Visits() []shimast.Kind {
  return []shimast.Kind{shimast.KindRegularExpressionLiteral}
}
func (regexpNoUselessEscapeAlias) Check(ctx *Context, node *shimast.Node) {
  pos, end := tokenRange(ctx.File, node)
  reportRegexEscapes(ctx, ctx.File.Text()[pos:end], pos)
}

func init() {
  Register(noUselessEscape{})
  Register(regexpNoUselessEscapeAlias{})
}
