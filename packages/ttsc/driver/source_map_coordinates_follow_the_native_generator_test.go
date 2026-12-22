package driver

import (
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestSourceMapCoordinatesFollowTheNativeGenerator verifies the correction of a
// preamble-bearing map reads positions and source names as the compiler's
// generator writes them.
//
// A wrong line terminator, a byte or rune column, or an unescaped file name
// moves every mapping of the file without failing the build.
//
//  1. Measure the line and UTF-16 column at the end of each text.
//  2. Resolve each source spelling against the map's directory.
//  3. Refuse segments whose shape the generator never writes.
//
// @evidence contracts/testing.md#behavioral-verification Calls the position, source-name and segment readers on literal inputs and asserts their coordinates, names and refusals.
// @evidence contracts/testing.md#independent-expectations ECMAScript's four line terminators, UTF-16 code units, file URL spelling and the source-map segment lengths define every literal.
// @evidence contracts/testing.md#distinguishing-cases Each terminator stands alone and paired, columns contrast one, two and three byte characters with a surrogate pair, and names contrast relative, rooted, POSIX URL, drive URL and percent text.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over literals; it opens no file and starts no process.
func TestSourceMapCoordinatesFollowTheNativeGenerator(t *testing.T) {
  for text, want := range map[string][2]int{
    "":                {0, 0},
    "abc":             {0, 3},
    "a\n":             {1, 0},
    "a\rb":            {1, 1},
    "a\r\nbc":         {1, 2},
    "a\n\rb":          {2, 1},
    "a\u2028b":        {1, 1},
    "a\u2029bc":       {1, 2},
    "\u00e9":          {0, 1},
    "\u6f22":          {0, 1},
    "\U0001d4b3b":     {0, 3},
    "\u00e9\n\u6f22x": {1, 2},
  } {
    if line, column := sourceMapPosition(text); line != want[0] || column != want[1] {
      t.Errorf("sourceMapPosition(%q) = %d:%d, want %d:%d", text, line, column, want[0], want[1])
    }
  }

  directory := shimtspath.RootedDirectoryPath("/project/src")
  for source, want := range map[string]string{
    "main.ts":                  "/project/src/main.ts",
    "../lib/a.ts":              "/project/lib/a.ts",
    "/other/a.ts":              "/other/a.ts",
    "C:/work/a.ts":             "C:/work/a.ts",
    "file:///home/me/a%20b.ts": "/home/me/a%20b.ts",
    "file:///C:/work/a%20b.ts": "C:/work/a%20b.ts",
    "a%2Fb.ts":                 "/project/src/a%2Fb.ts",
  } {
    if got := sourceMapFileName(source, directory); got != want {
      t.Errorf("sourceMapFileName(%q) = %q, want %q", source, got, want)
    }
  }

  keep := func(_, line, column int) (int, int, bool) { return line, column, true }
  for mappings, valid := range map[string]bool{
    "":            true,
    "A":           true,
    "AAAA":        true,
    "AAAAA":       true,
    "AAAAC,CAAAC": true,
    "AAAA,C;;AA":  false,
    "AA":          false,
    "AAA":         false,
    "AAAAAA":      false,
    "AA!A":        false,
  } {
    if got, ok := remapSourcePositions(mappings, keep); ok != valid || valid && got != mappings {
      t.Errorf("remapSourcePositions(%q) = %q %v, want valid=%v", mappings, got, ok, valid)
    }
  }
}
