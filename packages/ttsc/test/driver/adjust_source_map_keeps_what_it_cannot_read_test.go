package driver_test

import (
  "encoding/base64"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestAdjustSourceMapKeepsWhatItCannotRead verifies a text that is no map of
// moved positions leaves unchanged, byte for byte.
//
// The function reports whether it changed its input, and its caller publishes
// the result either way. A half-read map that was encoded again would lose
// fields that its reader needs.
//
//  1. Adjust each text that has no lines to drop, is no JSON, or lacks a field
//     of the expected type: the same text comes back, reported unchanged.
//  2. Adjust maps whose list of sources is missing or unreadable: every position
//     moves, since a map of one script need not say more.
//  3. Adjust inline trailers that are no base64, or hold a map with nothing to
//     move.
//
// @evidence contracts/testing.md#behavioral-verification The exported functions receive each text, and the whole result and its report are compared.
// @evidence contracts/testing.md#independent-expectations Texts and mapping strings are literal; a mapping of line 2 becomes one of line 1 when a line is dropped.
// @evidence contracts/testing.md#distinguishing-cases Each refused text lacks one fact that the adjusted ones have.
// @evidence contracts/testing.md#execution-ownership This Go unit rewrites literal texts in process.
func TestAdjustSourceMapKeepsWhatItCannotRead(t *testing.T) {
  // "AAEA" maps line 2 of the first source, and "AACA" its line 1.
  for _, test := range []struct {
    name, input, want string
    dropLines         int
  }{
    {"no lines", `{"mappings":"AAEA","sources":["a.ts"]}`, "", 0},
    {"a blank text", " \n", "", 1},
    {"no JSON", "{", "", 1},
    {"no mappings", `{"sources":["a.ts"]}`, "", 1},
    {"mappings of another type", `{"mappings":[],"sources":["a.ts"]}`, "", 1},
    {"texts of another type", `{"mappings":"","sources":["a.ts"],"sourcesContent":{}}`, "", 1},
    {"no sources", `{"mappings":"AAEA"}`, `{"mappings":"AACA"}`, 1},
    {"sources of another type", `{"mappings":"AAEA","sources":{}}`, `{"mappings":"AACA","sources":{}}`, 1},
  } {
    want, wantChanged := test.want, test.want != ""
    if !wantChanged {
      want = test.input
    }
    if output, changed := driver.AdjustSourceMapForPreamble(test.input, test.dropLines); changed != wantChanged || output != want {
      t.Errorf("%s: %q became %q, changed %v", test.name, test.input, output, changed)
    }
  }
  const trailer = "f();\n//# sourceMappingURL=data:application/json;base64,"
  settled := base64.StdEncoding.EncodeToString([]byte(`{"mappings":"","sources":["a.ts"]}`))
  for _, text := range []string{trailer + "!", trailer + settled + "\n"} {
    if output, changed := driver.AdjustEmittedSourceMap("dist/a.js", text, 1); changed || output != text {
      t.Errorf("%q became %q, changed %v", text, output, changed)
    }
  }
}
