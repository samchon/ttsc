package driver_test

import (
  "encoding/base64"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestAdjustEmittedSourceMapIgnoresNonCarriersAndStrayMarkers verifies the
// guards that keep inline-map correction from touching the wrong bytes: the
// carrier extension allowlist, the complete `//# sourceMappingURL=data:`
// marker, and the trailer's place as the output's last line.
//
// AdjustEmittedSourceMap only scans JavaScript/declaration outputs (not
// `.tsbuildinfo` etc.), and reads only the trailer the emitter writes: a full
// marker that starts the last non-blank line. A marker elsewhere is the
// program's own text, such as a string that builds a trailer
// (samchon/ttsc#1953). Without those guards it could be decoded and rewritten,
// corrupting the file. These are the negative twins for the inline positive
// case.
//
//  1. Feed a `.tsbuildinfo` whose body contains a real, well-formed inline map
//     trailer.
//  2. Feed a `.js` whose only `data:application/json;base64,` occurrence is
//     inside a string literal (no `//# sourceMappingURL=` trailer).
//  3. Feed a `.js` whose last line holds a complete, valid trailer after code on
//     the same line.
//  4. Feed a `.js` whose complete, valid trailer starts a line that more code
//     follows.
//  5. Assert each is returned unchanged with ok=false.
//
// @evidence contracts/testing.md#behavioral-verification Calls AdjustEmittedSourceMap and requires unchanged text and false for a populated non-carrier, a JavaScript string containing a data URL, and valid trailers that are not the output's last line or do not start it.
// @evidence contracts/testing.md#independent-expectations The authored populated input strings themselves independently establish exact byte preservation; the valid map uses the separate test-local codec and expectations do not use the production detector.
// @evidence contracts/testing.md#distinguishing-cases A valid trailer inside tsbuildinfo tests the extension guard; a data URL inside a JavaScript string tests marker admission; the same valid trailer mid-line and before more code tests the last-line rule, so only placement differs from the sibling dispatcher's positive case.
// @evidence contracts/testing.md#execution-ownership The owning Go driver unit calls the public operation on strings with no filesystem, producer or child process.
func TestAdjustEmittedSourceMapIgnoresNonCarriersAndStrayMarkers(t *testing.T) {
  const dropLines = 3
  mapJSON := makeMapJSON([]string{"src/a.ts"}, buildMappings([]absSeg{
    {genLine: 0, genCol: 0, srcIdx: 0, srcLine: 5, srcCol: 0},
  }))
  trailer := "//# sourceMappingURL=data:application/json;base64," +
    base64.StdEncoding.EncodeToString([]byte(mapJSON))

  // A non-carrier output (.tsbuildinfo) is never scanned, even with a real trailer.
  buildinfo := "{\"version\":\"x\"}\n" + trailer + "\n"
  if out, ok := driver.AdjustEmittedSourceMap("dist/out.tsbuildinfo", buildinfo, dropLines); ok || out != buildinfo {
    t.Fatalf(".tsbuildinfo must not be scanned for an inline map, got ok=%v", ok)
  }

  // A carrier .js whose only data: occurrence is a string literal, with no
  // `//# sourceMappingURL=` comment, must be left untouched.
  strayJS := "const s = \"data:application/json;base64,AAAA\";\nconsole.log(s);\n"
  if out, ok := driver.AdjustEmittedSourceMap("dist/out.js", strayJS, dropLines); ok || out != strayJS {
    t.Fatalf("a stray data: literal must not be treated as a trailer, got ok=%v", ok)
  }

  // A complete trailer that does not start the last line, or that more code
  // follows, is the program's text.
  for name, text := range map[string]string{
    "mid-line":    "const s = 1; " + trailer + "\n",
    "before-code": trailer + "\nconsole.log(1);\n",
  } {
    if out, ok := driver.AdjustEmittedSourceMap("dist/out.js", text, dropLines); ok || out != text {
      t.Fatalf("a %s marker must not be treated as a trailer, got ok=%v", name, ok)
    }
  }
}
