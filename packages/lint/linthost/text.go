// Questions about characters and strings that no syntax tree is needed for.
package linthost

import (
  "cmp"
  "slices"
  "strings"
  "unicode/utf16"
)

// isIdentifierPart reports whether `ch` can appear inside a JavaScript
// identifier in ASCII-oriented textual rule checks. It does not classify
// Unicode identifier parts; language keyword search uses the compiler scanner.
func isIdentifierPart(ch byte) bool {
  return (ch >= 'a' && ch <= 'z') ||
    (ch >= 'A' && ch <= 'Z') ||
    (ch >= '0' && ch <= '9') ||
    ch == '_' ||
    ch == '$'
}

func isASCIILetter(r rune) bool {
  return r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z'
}

// isAsciiDigit reports whether b is an ASCII decimal digit (0–9).
func isAsciiDigit(b byte) bool { return b >= '0' && b <= '9' }

func isHexDigit(r rune) bool {
  return r >= '0' && r <= '9' || r >= 'a' && r <= 'f' || r >= 'A' && r <= 'F'
}

// hexDigit converts an ASCII hex byte ('0'-'9', 'a'-'f', 'A'-'F') to its
// integer value. Returns -1 for non-hex bytes.
func hexDigit(b byte) int {
  switch {
  case b >= '0' && b <= '9':
    return int(b - '0')
  case b >= 'a' && b <= 'f':
    return int(b-'a') + 10
  case b >= 'A' && b <= 'F':
    return int(b-'A') + 10
  }
  return -1
}

// compareUTF16 compares strings by UTF-16 code units, matching the relational
// operators of JavaScript and the default order of its Array#sort.
func compareUTF16(left, right string) int {
  return slices.Compare(utf16.Encode([]rune(left)), utf16.Encode([]rune(right)))
}

// isExternalURL reports whether a URL names a scheme or a host, so that it can
// leave the site of the page.
func isExternalURL(value string) bool {
  value = strings.TrimSpace(value)
  if strings.HasPrefix(value, "//") {
    return true
  }
  scheme, _, found := strings.Cut(value, ":")
  return found && scheme != "" && !strings.ContainsAny(scheme, "/?#")
}

// firstLineBreak returns the first line break of text, `\r\n` or `\n`, or "" in
// a text of one line.
func firstLineBreak(text string) string {
  newline := strings.IndexByte(text, '\n')
  if newline < 0 {
    return ""
  }
  if newline > 0 && text[newline-1] == '\r' {
    return "\r\n"
  }
  return "\n"
}

// lineBreakOf returns the line break that a fix writes into source: the first
// one it has, or `\n` in a text of one line.
func lineBreakOf(source string) string {
  return cmp.Or(firstLineBreak(source), "\n")
}
