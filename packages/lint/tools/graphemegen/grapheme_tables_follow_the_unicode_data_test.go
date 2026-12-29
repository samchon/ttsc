package main

import (
  "errors"
  "fmt"
  "io"
  "maps"
  "net/http"
  "os"
  "path/filepath"
  "strings"
  "testing"
  "testing/iotest"
  "time"
)

// unicodeSite answers with authored files instead of the site of Unicode.
type unicodeSite struct {
  files map[string]string
  // refuse fails the request, and cut fails the reading of its answer.
  refuse, cut error
}

func (s unicodeSite) RoundTrip(request *http.Request) (*http.Response, error) {
  if s.refuse != nil {
    return nil, s.refuse
  }
  response := &http.Response{StatusCode: http.StatusOK, Status: "200 OK", Request: request}
  text, found := s.files[request.URL.String()]
  if !found {
    response.StatusCode, response.Status = http.StatusNotFound, "404 Not Found"
  }
  var body io.Reader = strings.NewReader(text)
  if s.cut != nil {
    body = iotest.ErrReader(s.cut)
  }
  response.Body = io.NopCloser(body)
  return response, nil
}

const (
  breakPage = "https://www.unicode.org/Public/16.0.0/ucd/auxiliary/GraphemeBreakProperty.txt"
  corePage  = "https://www.unicode.org/Public/16.0.0/ucd/DerivedCoreProperties.txt"
  emojiPage = "https://www.unicode.org/Public/16.0.0/ucd/emoji/emoji-data.txt"
  testPage  = "https://www.unicode.org/Public/16.0.0/ucd/auxiliary/GraphemeBreakTest.txt"
)

// TestGraphemeTablesFollowTheUnicodeData verifies that the generator turns the
// Unicode files into the tables that the lint host compiles, and writes nothing
// from files it does not understand.
//
// The tables decide where a user-perceived character ends. A value that a later
// Unicode version adds, or a page that is no data file, would leave wrong tables
// that still compile.
//
//  1. Serve small files that use every class, out of order, with neighbors that
//     join and neighbors that do not. Require both written files.
//  2. Compare the declarations around the tables with the checked-in file.
//  3. Generate again. Require that no file is written.
//  4. Break one file or answer at a time. Require the reason, and no file.
//  5. Block the places of the output. Require a failure.
//
// @evidence contracts/testing.md#behavioral-verification Runs the whole generator over an authored site and compares the files it writes.
// @evidence contracts/testing.md#independent-expectations The rows are written by hand from UAX #44's file format, and the checked-in tables fix the declarations that the lint host compiles against.
// @evidence contracts/testing.md#distinguishing-cases Neighbors of one class join and those of two do not. A property line of another kind is passed over, while a wrong count of fields, an unknown value, a malformed, descending or overlapping range and a file without its version each fail alone.
// @evidence contracts/testing.md#execution-ownership The site is a transport of this test, so nothing is downloaded, and every output lies in a temporary folder.
func TestGraphemeTablesFollowTheUnicodeData(t *testing.T) {
  pages := map[string]string{
    breakPage: `# GraphemeBreakProperty-16.0.0.txt

200D          ; ZWJ # Cf       ZERO WIDTH JOINER
0600..0605    ; Prepend # Cf   [6] ARABIC NUMBER SIGN
0903          ; SpacingMark
000D          ; CR
000A          ; LF
000B..000C    ; Control
0000..0009    ; Control
0301..036F    ; Extend
0300          ; Extend
1F1E6..1F1FF  ; Regional_Indicator
1100..115F    ; L
1160..11A7    ; V
11A8..11FF    ; T
AC00          ; LV
AC01..AC1B    ; LVT
# EOF
`,
    corePage: `# DerivedCoreProperties-16.0.0.txt
0041..005A    ; Uppercase
094D          ; InCB; Linker
0915..0939    ; InCB; Consonant
0300..034E    ; InCB; Extend
`,
    emojiPage: `# Used with Emoji Version 16.0 and subsequent minor revisions
0023          ; Emoji
1F600..1F64F  ; Extended_Pictographic# E0.6
00A9          ; Extended_Pictographic# E0.6
1F650         ; Extended_Pictographic# E0.0
`,
    testPage: "# GraphemeBreakTest-16.0.0.txt\n÷ 0020 ÷ 0020 ÷\t#  a tab stays\n",
  }
  const tables = `var graphemeBreakRanges = [...]graphemeBreakRange{
  {lo: 0x0000, hi: 0x0009, class: graphemeBreakControl},
  {lo: 0x000A, hi: 0x000A, class: graphemeBreakLF},
  {lo: 0x000B, hi: 0x000C, class: graphemeBreakControl},
  {lo: 0x000D, hi: 0x000D, class: graphemeBreakCR},
  {lo: 0x0300, hi: 0x036F, class: graphemeBreakExtend},
  {lo: 0x0600, hi: 0x0605, class: graphemeBreakPrepend},
  {lo: 0x0903, hi: 0x0903, class: graphemeBreakSpacingMark},
  {lo: 0x1100, hi: 0x115F, class: graphemeBreakL},
  {lo: 0x1160, hi: 0x11A7, class: graphemeBreakV},
  {lo: 0x11A8, hi: 0x11FF, class: graphemeBreakT},
  {lo: 0x200D, hi: 0x200D, class: graphemeBreakZWJ},
  {lo: 0xAC00, hi: 0xAC00, class: graphemeBreakLV},
  {lo: 0xAC01, hi: 0xAC1B, class: graphemeBreakLVT},
  {lo: 0x1F1E6, hi: 0x1F1FF, class: graphemeBreakRegionalIndicator},
}

var indicConjunctBreakRanges = [...]indicConjunctBreakRange{
  {lo: 0x0300, hi: 0x034E, class: indicConjunctBreakExtend},
  {lo: 0x0915, hi: 0x0939, class: indicConjunctBreakConsonant},
  {lo: 0x094D, hi: 0x094D, class: indicConjunctBreakLinker},
}

var extendedPictographicRanges = [...]unicodeRange{
  {lo: 0x00A9, hi: 0x00A9},
  {lo: 0x1F600, hi: 0x1F650},
}
`
  outputs := func(root string) (string, string) {
    return filepath.Join(root, "linthost", "grapheme_tables_gen.go"),
      filepath.Join(root, "test", "testdata", "unicode", "16.0.0", "GraphemeBreakTest.txt")
  }
  read := func(file string) string {
    t.Helper()
    text, err := os.ReadFile(file)
    if err != nil {
      t.Fatal(err)
    }
    return string(text)
  }

  root := t.TempDir()
  generate(root, unicodeSite{files: pages})
  table, data := outputs(root)
  declarations, rows, _ := strings.Cut(read(table), "var graphemeBreakRanges")
  if got := "var graphemeBreakRanges" + rows; got != tables {
    t.Errorf("the tables are\n%s\nwant\n%s", got, tables)
  }
  own, _ := outputs(filepath.Join("..", ".."))
  checkedIn, _, _ := strings.Cut(strings.ReplaceAll(read(own), "\r\n", "\n"), "var graphemeBreakRanges")
  if declarations != checkedIn {
    t.Errorf("the declarations are\n%s\nand the checked-in ones\n%s", declarations, checkedIn)
  }
  if got := read(data); got != pages[testPage] {
    t.Errorf("the test data became %q", got)
  }
  old := time.Now().Add(-time.Hour).Truncate(time.Second)
  for _, file := range []string{table, data} {
    if err := os.Chtimes(file, old, old); err != nil {
      t.Fatal(err)
    }
  }
  generate(root, unicodeSite{files: pages})
  for _, file := range []string{table, data} {
    if info, err := os.Stat(file); err != nil || !info.ModTime().Equal(old) {
      t.Errorf("%s was written again with the same text: %v", filepath.Base(file), err)
    }
  }

  failure := func(run func()) (reason string) {
    defer func() { reason = fmt.Sprint(recover()) }()
    run()
    return ""
  }
  fails := func(site unicodeSite, want string) {
    t.Helper()
    root := t.TempDir()
    if reason := failure(func() { generate(root, site) }); !strings.Contains(reason, want) {
      t.Errorf("the generator ends with %q, want %q", reason, want)
    }
    if entries, err := os.ReadDir(root); err != nil || len(entries) != 0 {
      t.Errorf("%s: a failed run left %v %v", want, entries, err)
    }
  }
  fails(unicodeSite{refuse: errors.New("no route")}, "no route")
  fails(unicodeSite{files: pages, cut: errors.New("cut answer")}, "cut answer")
  for page, name := range map[string]string{
    breakPage: "GraphemeBreakProperty-16.0.0.txt",
    corePage:  "DerivedCoreProperties-16.0.0.txt",
    emojiPage: "Emoji Version 16.0",
    testPage:  "GraphemeBreakTest-16.0.0.txt",
  } {
    without := maps.Clone(pages)
    delete(without, page)
    fails(unicodeSite{files: without}, "GET "+page+": 404 Not Found")
    without[page] = strings.ReplaceAll(pages[page], "16.0", "15.1")
    fails(unicodeSite{files: without}, fmt.Sprintf("expected version marker %q", name))
  }
  for _, broken := range []struct{ page, line, want string }{
    {breakPage, "0041 ; CR ; more", "unexpected GraphemeBreakProperty fields"},
    {breakPage, "0041 ; Novel", `unknown Grapheme_Cluster_Break value "Novel"`},
    {breakPage, "0041..0042..0043 ; L", "invalid code-point range"},
    {breakPage, "0043..0042 ; L", "descending code-point range"},
    {breakPage, "004G ; L", `invalid code point "004G"`},
    {breakPage, "110000 ; L", `invalid code point "110000"`},
    {breakPage, "-41 ; L", `invalid code point "-41"`},
    {breakPage, "0041..0043 ; L\n0043 ; V", "overlapping ranges U+0041..U+0043 and U+0043..U+0043"},
    {breakPage, "0041..0043 ; L\n0041 ; L", "overlapping ranges U+0041..U+0041 and U+0041..U+0043"},
    {corePage, "0915 ; InCB", "unexpected Indic_Conjunct_Break fields"},
    {corePage, "0915 ; InCB; Novel", `unknown Indic_Conjunct_Break value "Novel"`},
  } {
    changed := maps.Clone(pages)
    changed[broken.page] += broken.line + "\n"
    fails(unicodeSite{files: changed}, broken.want)
  }
  for page, want := range map[string]string{
    breakPage: "Grapheme_Cluster_Break produced no ranges",
    corePage:  "Indic_Conjunct_Break produced no ranges",
    emojiPage: "Extended_Pictographic produced no ranges",
  } {
    empty := maps.Clone(pages)
    empty[page], _, _ = strings.Cut(pages[page], "\n")
    fails(unicodeSite{files: empty}, want)
  }
  if reason := failure(func() { fetch(unicodeSite{files: pages}, "%") }); !strings.Contains(reason, "invalid URL escape") {
    t.Errorf("a malformed address ends with %q", reason)
  }
  if reason := failure(func() { renderTables([]propertyRange{{constant: "}"}}, nil, nil) }); !strings.Contains(reason, "format generated tables") {
    t.Errorf("a table that does not parse ends with %q", reason)
  }

  blocked := t.TempDir()
  table, _ = outputs(blocked)
  if err := os.MkdirAll(table, 0o755); err != nil {
    t.Fatal(err)
  }
  if reason := failure(func() { generate(blocked, unicodeSite{files: pages}) }); reason == "<nil>" {
    t.Error("a folder was overwritten with the tables")
  }
  below := filepath.Join(data, "module")
  if reason := failure(func() { generate(below, unicodeSite{files: pages}) }); reason == "<nil>" {
    t.Error("tables were written below a file")
  }
}
