package linthost

import (
  "strings"
  "testing"
)

// TestJSONDocumentChecksOnlyTheSuffix verifies that classifying compiler
// reads needs no lowercase copy of the path (#3164).
//
//  1. Prepare ordinary sources and JSON documents under a mixed-case root.
//  2. Check short names, mixed case, Unicode and misleading suffixes.
//  3. Require zero allocations across a complete classification pass.
//
// @evidence contracts/testing.md#behavioral-verification The predicate used for lookup recording and resident edit admission runs for each authored path.
// @evidence contracts/testing.md#independent-expectations Only a terminal .json in any ASCII case qualifies. A prefix cannot influence the result.
// @evidence contracts/testing.md#distinguishing-cases A long mixed-case prefix exposes whole-path folding on both hits and misses. A trailing extension rejects nested JSON names.
// @evidence contracts/testing.md#execution-ownership All names are in memory. AllocsPerRun runs sequentially without filesystem operations.
func TestJSONDocumentChecksOnlyTheSuffix(t *testing.T) {
  root := strings.Repeat("WorkSpace/\u03a3/", 128)
  cases := []struct {
    name string
    json bool
  }{
    {"", false},
    {"json", false},
    {".json", true},
    {root + "entry.ts", false},
    {root + "PACKAGE.JsOn", true},
    {root + "\u65e5\u672c.json", true},
    {root + "entry.json.ts", false},
    {root + "entry.json/", false},
    {root + "entry.j\u017fon", false},
  }
  allocations := testing.AllocsPerRun(10, func() {
    for _, test := range cases {
      if isJSONDocument(test.name) != test.json {
        t.Fatalf("wrong document classification for %q", test.name)
      }
    }
  })
  if allocations != 0 {
    t.Errorf("JSON classification allocated %.0f times", allocations)
  }
}
