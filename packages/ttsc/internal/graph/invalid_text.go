package graph

import (
  "strings"
  "unicode/utf8"
)

// rewriteText rewrites each run of valid UTF-8 in text with valid, and each
// byte outside such a run with invalid.
//
// The compiler holds a lone surrogate of a string literal, and a file name of
// Linux, as bytes that are no UTF-8. JSON replaces every such byte with the
// same U+FFFD, so an identity must quote them before it reaches the wire
// (samchon/ttsc#2919).
func rewriteText(text string, valid func(string) string, invalid func(byte) string) string {
  if utf8.ValidString(text) {
    return valid(text)
  }
  var out strings.Builder
  start := 0
  for index := 0; index < len(text); {
    char, size := utf8.DecodeRuneInString(text[index:])
    if char == utf8.RuneError && size == 1 {
      out.WriteString(valid(text[start:index]))
      out.WriteString(invalid(text[index]))
      start = index + 1
    }
    index += size
  }
  out.WriteString(valid(text[start:]))
  return out.String()
}

// quoteInvalidByte writes one byte that is no UTF-8 as visible text: `\xE9`.
func quoteInvalidByte(value byte) string {
  const digits = "0123456789ABCDEF"
  return string([]byte{'\\', 'x', digits[value>>4], digits[value&0x0F]})
}

// unquoteInvalidByte reads what quoteInvalidByte wrote at the start of text. A
// byte below 0x80 is always valid UTF-8, so it is never quoted.
func unquoteInvalidByte(text string) (byte, bool) {
  if len(text) < 4 || text[0] != '\\' || text[1] != 'x' {
    return 0, false
  }
  high := strings.IndexByte("0123456789ABCDEF", text[2])
  low := strings.IndexByte("0123456789ABCDEF", text[3])
  if high < 8 || low < 0 {
    return 0, false
  }
  return byte(high<<4 | low), true
}
