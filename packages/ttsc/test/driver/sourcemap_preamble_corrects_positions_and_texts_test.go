package driver_test

import (
  "encoding/json"
  "reflect"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestAdjustSourceMapForPreambleCorrectsPositionsAndTexts Verifies a map leads
// to the authored source again after a preamble moved it down.
//
// A map stores each position as a difference from the one before. A mapping that
// is removed must therefore leave every later one where it was, in its column,
// its source and its name. The embedded text has its own correction, because a
// source with comments alone has text and no mapping.
//
//  1. Build a map over two scripts and a JSON file, for a preamble of 3 lines.
//  2. Require the whole mapping string and every embedded text.
//  3. Repeat with a map that has no mappings, and with one that needs nothing.
//
// @evidence contracts/testing.md#behavioral-verification AdjustSourceMapForPreamble rewrites each authored map, and the complete mapping string and embedded texts are compared.
// @evidence contracts/testing.md#independent-expectations Both mapping strings are built from absolute positions by this package's own test encoder, which shares nothing with the product's; texts are literal.
// @evidence contracts/testing.md#distinguishing-cases Removed mappings stand before a kept one on their line, and between two names; source lines 2 and 3 meet the preamble's end; a JSON source keeps a low line; one mapping has no source. A text is long, short, absent, or holds characters an HTML-safe encoder would escape.
// @evidence contracts/testing.md#execution-ownership This Go unit rewrites literal JSON in process, without a compiler or a file.
func TestAdjustSourceMapForPreambleCorrectsPositionsAndTexts(t *testing.T) {
  const dropLines = 3
  build := func(mappings string, contents ...any) string {
    text, err := json.Marshal(map[string]any{
      "version": 3, "file": "out.js", "names": []string{"x", "y", "z"},
      "sources":  []string{"a.ts", "b.json", "c.ts", "d.ts"},
      "mappings": mappings, "sourcesContent": contents,
    })
    if err != nil {
      t.Fatal(err)
    }
    return string(text)
  }
  // A mapping without a source, seven columns after the last one.
  bare := "," + encodeVLQField(7)
  shifted := buildMappings([]absSeg{
    {genLine: 0, genCol: 3, srcLine: 1, srcCol: 4, nameIdx: 0, hasName: true},
    {genLine: 0, genCol: 10, srcLine: 5, srcCol: 8, nameIdx: 1, hasName: true},
    {genLine: 1, genCol: 0, srcIdx: 1, srcLine: 5},
    {genLine: 1, genCol: 4, srcIdx: 1, srcLine: 1},
    {genLine: 2, genCol: 2, srcLine: 3, srcCol: 1},
    {genLine: 2, genCol: 5, srcLine: 2, srcCol: 9, nameIdx: 0, hasName: true},
    {genLine: 4, genCol: 2, srcIdx: 2, srcLine: 40, srcCol: 70, nameIdx: 2, hasName: true},
  }) + bare
  authored := buildMappings([]absSeg{
    {genLine: 0, genCol: 10, srcLine: 2, srcCol: 8, nameIdx: 1, hasName: true},
    {genLine: 1, genCol: 0, srcIdx: 1, srcLine: 5},
    {genLine: 1, genCol: 4, srcIdx: 1, srcLine: 1},
    {genLine: 2, genCol: 2, srcLine: 0, srcCol: 1},
    {genLine: 4, genCol: 2, srcIdx: 2, srcLine: 37, srcCol: 70, nameIdx: 2, hasName: true},
  }) + bare
  const code = "const x: Array<number> = a && b;\n"
  for _, test := range []struct{ name, input, want string }{
    {
      "positions and texts",
      build(shifted, "// 1\n// 2\n// 3\n"+code, "{\n\"k\":\n1\n}\n", nil, "x\ny\n"),
      build(authored, code, "{\n\"k\":\n1\n}\n", nil, "x\ny\n"),
    },
    {
      "a text without mappings",
      build("", "// 1\n// 2\n// 3\n// only a comment\n"),
      build("", "// only a comment\n"),
    },
  } {
    t.Run(test.name, func(t *testing.T) {
      output, changed := driver.AdjustSourceMapForPreamble(test.input, dropLines)
      var got, want map[string]any
      if err := json.Unmarshal([]byte(output), &got); err != nil {
        t.Fatal(err)
      }
      if err := json.Unmarshal([]byte(test.want), &want); err != nil {
        t.Fatal(err)
      }
      if !changed || !reflect.DeepEqual(got, want) {
        t.Fatalf("changed=%v\n got: %v\nwant: %v", changed, got, want)
      }
      if test.name == "positions and texts" && !strings.Contains(output, "Array<number> = a && b") {
        t.Fatalf("the text was escaped for HTML: %s", output)
      }
    })
  }
  untouched := build(buildMappings([]absSeg{{srcIdx: 1, srcLine: 5}}), nil, "{}\n")
  if output, changed := driver.AdjustSourceMapForPreamble(untouched, dropLines); changed || output != untouched {
    t.Errorf("a map of a JSON source changed: %s", output)
  }
}
