package driver_test

import (
  "encoding/base64"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestAdjustEmittedSourceMapDispatchesInlineAndExternal verifies the emitted-file
// dispatcher: external `.map` files are corrected as raw JSON, inline base64 maps
// embedded in a `//# sourceMappingURL=data:...` JS trailer are decoded/corrected/
// re-encoded in place, and files with no map are left untouched.
//
// The preamble shift corrupts inline maps exactly like external ones, but inline
// maps live inside the `.js` text (no `.map` file), so a `.map`-suffix-only check
// would silently skip them. This pins all three shapes.
//
//  1. Build a shifted single-source map (dropLines 3, real code at source line 5).
//  2. Feed it as an external `.map`, as an inline data-URL JS trailer, and as a
//     plain `.js` with no map.
//  3. Assert external + inline both move the real segment to source line 2 and the
//     no-map text is returned unchanged with ok=false.
//
// @evidence contracts/testing.md#behavioral-verification Calls AdjustEmittedSourceMap on external JSON, inline base64 JavaScript, plain JavaScript and zero-shift inputs; requires changed external/inline results at literal source line 2, preserves the authored JavaScript prefix, and requires exact unchanged negative inputs.
// @evidence contracts/testing.md#independent-expectations The authored segment source line 5 shifted by three owes literal line 2. Test-local VLQ encoding/decoding and standard base64 inspect output without calling the production encoder.
// @evidence contracts/testing.md#distinguishing-cases External and inline carriers are positive controls; plain JavaScript and zero shift must return the exact original text with false.
// @evidence contracts/testing.md#execution-ownership The owning Go driver unit runs source-map transformation directly in process with string inputs; no compiler host or product artifact is required.
func TestAdjustEmittedSourceMapDispatchesInlineAndExternal(t *testing.T) {
  const dropLines = 3
  sources := []string{"src/a.ts"}
  mapJSON := makeMapJSON(sources, buildMappings([]absSeg{
    {genLine: 0, genCol: 0, srcIdx: 0, srcLine: 5, srcCol: 0},
  }))

  // External .map: corrected as raw JSON.
  external, ok := driver.AdjustEmittedSourceMap("dist/out.js.map", mapJSON, dropLines)
  if !ok {
    t.Fatal("external .map should be adjusted")
  }
  if got := parseMappings(mappingsOf(external)); len(got) != 1 || got[0].srcLine != 2 {
    t.Fatalf("external: want one segment at source line 2, got %#v", got)
  }

  // Inline base64 map embedded in the JS trailer.
  inlineJS := "\"use strict\";\nconsole.log(1);\n//# sourceMappingURL=data:application/json;base64," +
    base64.StdEncoding.EncodeToString([]byte(mapJSON)) + "\n"
  adjustedJS, ok := driver.AdjustEmittedSourceMap("dist/out.js", inlineJS, dropLines)
  if !ok {
    t.Fatal("inline map JS should be adjusted")
  }
  marker := "base64,"
  start := strings.LastIndex(adjustedJS, marker) + len(marker)
  end := start
  for end < len(adjustedJS) && adjustedJS[end] != '\n' {
    end++
  }
  raw, err := base64.StdEncoding.DecodeString(adjustedJS[start:end])
  if err != nil {
    t.Fatalf("re-encoded inline map is not valid base64: %v", err)
  }
  if got := parseMappings(mappingsOf(string(raw))); len(got) != 1 || got[0].srcLine != 2 {
    t.Fatalf("inline: want one segment at source line 2, got %#v", got)
  }
  // The JS body around the trailer must be preserved.
  if !strings.HasPrefix(adjustedJS, "\"use strict\";\nconsole.log(1);\n") {
    t.Fatalf("inline adjust corrupted the JS body:\n%s", adjustedJS)
  }

  // Every output the emitter can end with an inline map takes the same text.
  for name, carries := range map[string]bool{
    "out.jsx": true, "out.mjs": true, "out.cjs": true, "out.d.ts": true, "out.d.mts": true, "out.d.cts": true,
    "out.ts": false, "out.json": false, "out.txt": false,
  } {
    want := inlineJS
    if carries {
      want = adjustedJS
    }
    if out, ok := driver.AdjustEmittedSourceMap("dist/"+name, inlineJS, dropLines); ok != carries || out != want {
      t.Errorf("%s: adjusted %v, want %v:\n%s", name, ok, carries, out)
    }
  }

  // Plain JS with no source map: untouched.
  plain := "console.log(1);\n"
  if out, ok := driver.AdjustEmittedSourceMap("dist/out.js", plain, dropLines); ok || out != plain {
    t.Fatalf("plain JS must be left unchanged, got ok=%v out=%q", ok, out)
  }

  // No preamble (dropLines <= 0): no-op.
  if out, ok := driver.AdjustEmittedSourceMap("dist/out.js.map", mapJSON, 0); ok || out != mapJSON {
    t.Fatalf("dropLines<=0 must be a no-op, got ok=%v", ok)
  }
}
