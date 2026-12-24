package linthost

import "testing"

// TestDirectivesScanOnlyAFileThatCanHoldOne verifies that a file is scanned for
// its comments only when it spells a directive marker.
//
// `aria-disabled` holds the tail of a marker, and the sources of a UI project
// are full of it.
//
//  1. Parse the directives of files that spell similar names, each with a
//     comment. None is scanned.
//  2. Parse every marker of both families. Each file is scanned and gives its
//     directive.
//  3. Parse a marker inside a string. The file is scanned and gives none.
//
// @evidence contracts/testing.md#behavioral-verification The parser decides for each linted file whether its comments must be read.
// @evidence contracts/testing.md#independent-expectations Whether a scan ran is read from the shared comment list itself: a list nobody asked for still runs its first request.
// @evidence contracts/testing.md#distinguishing-cases The attribute and class names hold `-disable` and `-enable` but no marker, and the string holds a marker but no comment.
// @evidence contracts/testing.md#execution-ownership Each row parses one source of a few bytes in process.
func TestDirectivesScanOnlyAFileThatCanHoldOne(t *testing.T) {
  for _, row := range []struct {
    source  string
    scanned bool
    records int
  }{
    {source: "// note\nconst a = { \"aria-disabled\": true };\n"},
    {source: "// focus-enabled\nconst a = \"is-disabled\";\n"},
    {source: "/* eslint-disable */\n", scanned: true, records: 1},
    {source: "/* eslint-enable no-var */\n", scanned: true, records: 1},
    {source: "// eslint-disable-line\n", scanned: true, records: 1},
    {source: "// eslint-disable-next-line\n", scanned: true, records: 1},
    {source: "/* lint-disable */\n", scanned: true, records: 1},
    {source: "/* lint-enable */\n", scanned: true, records: 1},
    {source: "// lint-disable-line no-var\n", scanned: true, records: 1},
    {source: "// lint-disable-next-line\n", scanned: true, records: 1},
    {source: "const a = \"// eslint-disable\";\n", scanned: true},
  } {
    var comments sharedFileComments
    directives := parseLintInlineDirectives(parseTS(t, row.source), &comments)
    scanned := true
    comments.once.Do(func() { scanned = false })
    records := 0
    if directives != nil {
      records = len(directives.records)
    }
    if scanned != row.scanned || records != row.records {
      t.Errorf("%q: scanned %t with %d directives, want %t with %d", row.source, scanned, records, row.scanned, row.records)
    }
  }
}
