package linthost

import (
  "testing"
  "unicode/utf8"
)

// TestLSPPositionColumnsCountUTF16AcrossPlanes verifies raw-text byte offsets
// become UTF-16 columns regardless of the preceding text's byte or scalar width.
//
// byteOffsetToLSPPosition converts raw-text offsets for whole-document edits, and
// lspPositions the offsets of findings and suggestions over the compiler's line
// map. Both answer one editor, so both must name one position.
// The sidecar protocol has no encoding field: ttscserver pins sessions to UTF-16
// at initialization. An astral rune is the boundary where bytes, runes, and
// UTF-16 units all differ at once, and a combining mark is the boundary where one
// grapheme still costs two units. U+2028 and U+2029 end a line for the compiler
// and none for the editor (samchon/ttsc#2928).
//
//  1. Convert byte offsets in ASCII, BMP CJK, astral, and combining text.
//  2. Assert the line walk over LF, CRLF and CR, and across U+2028 and U+2029.
//  3. Assert the clamping boundaries: negative, past-end, and mid-rune offsets.
//
// @evidence contracts/testing.md#behavioral-verification Both converters produce literal line/UTF-16 columns for ASCII, BMP, astral and combining text, end lines at LF, CRLF and lone CR alone, and clamp negative and past-end offsets. The raw-text one also stops before a rune the offset splits.
// @evidence contracts/testing.md#independent-expectations The authored numeric line/column table follows UTF-16 unit widths and the three line endings of the LSP text-document specification; no second converter or compiler line map generates expected coordinates.
// @evidence contracts/testing.md#distinguishing-cases Start, ASCII, three-byte BMP, four-byte astral and combining marks distinguish byte/scalar/grapheme counting. LF, CRLF and CR start a line and the two Unicode separators do not, before, between and after ordinary lines.
// @evidence contracts/testing.md#execution-ownership Each authored text is passed to both converters in the Go process, parsed for the second one, and compared with literal coordinates. No native artifact, install or product process runs.
func TestLSPPositionColumnsCountUTF16AcrossPlanes(t *testing.T) {
  cases := []struct {
    name          string
    text          string
    offset        int
    wantLine      int
    wantCharacter int
  }{
    {
      name:          "the start of the document",
      text:          "const value = 1;",
      offset:        0,
      wantCharacter: 0,
    },
    {
      name:          "ascii counts one unit per byte",
      text:          "const value = 1;",
      offset:        11,
      wantCharacter: 11,
    },
    {
      name:          "bmp cjk is one unit and three bytes",
      text:          "const 变量 = 1;",
      offset:        12,
      wantCharacter: 8,
    },
    {
      name:          "an astral rune is two units and four bytes",
      text:          "const \U0001D499 = 1;",
      offset:        10,
      wantCharacter: 8,
    },
    {
      name:          "an astral letter of a name is two units",
      text:          "x\U00010437var",
      offset:        5,
      wantCharacter: 3,
    },
    {
      name:          "a combining mark costs its own unit",
      text:          "const e\u0301 = 1;",
      offset:        9,
      wantCharacter: 8,
    },
    {
      name:          "a line feed starts the next line at column zero",
      text:          "a\nconst \U0001D499",
      offset:        12,
      wantLine:      1,
      wantCharacter: 8,
    },
    {
      name:          "a carriage return pair is one line break",
      text:          "a\r\nconst \U0001D499",
      offset:        13,
      wantLine:      1,
      wantCharacter: 8,
    },
    {
      name:          "an offset past the end clamps to the end",
      text:          "abc",
      offset:        99,
      wantCharacter: 3,
    },
    {name: "lone carriage return starts a line", text: "a\rb", offset: 3, wantLine: 1, wantCharacter: 1},
    {name: "unicode line separator is one unit of its line", text: "a\u2028b", offset: 5, wantCharacter: 3},
    {name: "unicode paragraph separator is one unit of its line", text: "a\u2029b", offset: 5, wantCharacter: 3},
    {name: "separators among line endings start no line", text: "a\u2028\n\u2029b\r\nc", offset: 12, wantLine: 2, wantCharacter: 1},
    {name: "a separator behind the offset moves nothing", text: "a\nb\u2028", offset: 3, wantLine: 1, wantCharacter: 1},
    {name: "a separator on an earlier line moves nothing", text: "a\u2028b\ncd", offset: 7, wantLine: 1, wantCharacter: 1},
    {name: "an offset between the halves of a pair is behind its return", text: "a\r\nb", offset: 2, wantLine: 1},
    {
      name:          "a negative offset clamps to the start",
      text:          "abc",
      offset:        -5,
      wantCharacter: 0,
    },
    {
      name:          "an offset inside a rune stops before it",
      text:          "变",
      offset:        1,
      wantCharacter: 0,
    },
  }

  for _, testCase := range cases {
    t.Run(testCase.name, func(t *testing.T) {
      got := byteOffsetToLSPPosition(testCase.text, testCase.offset)
      if got.Line != testCase.wantLine || got.Character != testCase.wantCharacter {
        t.Errorf("byteOffsetToLSPPosition = {line:%d character:%d}, want {line:%d character:%d}",
          got.Line, got.Character, testCase.wantLine, testCase.wantCharacter)
      }
      if testCase.offset > 0 && testCase.offset < len(testCase.text) && !utf8.RuneStart(testCase.text[testCase.offset]) {
        return // No finding of a parsed file starts or ends inside a rune.
      }
      positions, file := lspPositions{}, parseTS(t, testCase.text)
      for _, when := range []string{"first", "second"} {
        if got := positions.at(file, testCase.offset); got.Line != testCase.wantLine || got.Character != testCase.wantCharacter {
          t.Errorf("the %s lspPositions.at = {line:%d character:%d}, want {line:%d character:%d}",
            when, got.Line, got.Character, testCase.wantLine, testCase.wantCharacter)
        }
      }
    })
  }
}
