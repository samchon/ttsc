package lspserver

import (
  "testing"
)

// TestOffsetForPositionCountsUTF16 pins the position conversion.
//
// LSP counts a position's character in UTF-16 code units, not bytes. A line
// holding an emoji or CJK text would otherwise land the cursor mid-token, and
// the line prefix — which every trigger matches against — would be cut in the
// wrong place. The failure is silent: completion just stops appearing on lines
// with non-ASCII text.
//
//  1. Convert an ASCII position.
//  2. Convert past CJK text, which is one UTF-16 unit but three bytes.
//  3. Convert past an emoji, which is a surrogate pair — two units, four bytes.
//
// @evidence contracts/testing.md#behavioral-verification offsetForPosition counts an LSP character in UTF-16 units: ASCII, CJK text (one unit, three bytes) and an emoji (two units, four bytes) all yield the right text prefix.
// @evidence contracts/testing.md#independent-expectations The expected prefixes are literal strings derived from the UTF-16 definition in the LSP specification.
// @evidence contracts/testing.md#distinguishing-cases Four positive rows cover ASCII, a second LF-separated line, two BMP CJK characters and an astral emoji; a separate line-five request on one line must fail. Surrogate-interior columns and malformed text are not exercised.
// @evidence contracts/testing.md#execution-ownership The discoverable Go unit directly calls actual offsetForPosition and compares string slices with authored literal prefixes. Its delegating lspPositionToByteOffset runs in the same process; no substitute operation, native child, temporary project, installed consumer or product host is used.
func TestOffsetForPositionCountsUTF16(t *testing.T) {
  cases := []struct {
    text      string
    line      int
    character int
    want      string
  }{
    {"abc", 0, 2, "ab"},
    {"/**\n * @evi", 1, 7, "/**\n * @evi"},
    // 가격 is two runes, two UTF-16 units, six bytes.
    {"// 가격 x", 0, 5, "// 가격"},
    // An emoji past the BMP costs two units.
    {"// 🚀 x", 0, 5, "// 🚀"},
  }
  for _, entry := range cases {
    offset, ok := offsetForPosition(entry.text, entry.line, entry.character)
    if !ok {
      t.Errorf("offsetForPosition(%q, %d, %d) failed", entry.text, entry.line, entry.character)
      continue
    }
    if got := entry.text[:offset]; got != entry.want {
      t.Errorf(
        "offsetForPosition(%q, %d, %d) cut at %q, want %q",
        entry.text, entry.line, entry.character, got, entry.want,
      )
    }
  }

  if _, ok := offsetForPosition("one line", 5, 0); ok {
    t.Error("a line past the end must fail rather than clamp silently")
  }
}
