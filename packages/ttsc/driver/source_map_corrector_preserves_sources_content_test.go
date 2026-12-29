package driver

import (
  "encoding/json"
  "os"
  "path/filepath"
  "testing"
)

// TestSourceMapCorrectorPreservesSourcesContent verifies that
// Program.NewSourceMapCorrector strips the injected preamble from any present
// non-null sourcesContent entry even when compiler inlineSources is false, and
// that sourceMapPosition computes UTF-16 columns with zero heap allocations.
//
//  1. Load a sourceMap-enabled Program with inlineSources disabled and a source
//     preamble.
//  2. Pass an external .js.map carrying a non-null sourcesContent entry through
//     NewSourceMapCorrector and assert the preamble is stripped rather than
//     replaced with an empty string.
//  3. Pass a map without sourcesContent and assert mappings still shift cleanly.
//  4. Verify sourceMapPosition coordinates across CRLF, Unicode line breaks and
//     astral runes, and enforce zero heap allocations per call.
//
// @evidence contracts/testing.md#behavioral-verification Calls Program.NewSourceMapCorrector and sourceMapPosition directly on a minimal one-file Program with inlineSources disabled.
// @evidence contracts/testing.md#independent-expectations Authored source text, VLQ line shifts, UTF-16 code-unit lengths and the zero-allocation bound are derived independently from the source-map v3 and ECMAScript UTF-16 specifications.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes maps with and without sourcesContent under inlineSources=false, ASCII/CRLF/Unicode-separator/surrogate-pair inputs, and catches eager-empty-string corruption and slice allocations.
// @evidence contracts/testing.md#execution-ownership Pure Go unit test owned by package driver using t.TempDir with no external processes, builds or hosts.
func TestSourceMapCorrectorPreservesSourcesContent(t *testing.T) {
  dir := t.TempDir()
  tsconfig := `{"compilerOptions":{"sourceMap":true,"inlineSources":false,"outDir":"dist"}}`
  authored := "export const answer = 42;\n"
  preamble := "// banner\n"
  if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(tsconfig), 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(dir, "index.ts"), []byte(authored), 0o644); err != nil {
    t.Fatal(err)
  }

  prog, diags, err := LoadProgram(dir, "tsconfig.json", LoadProgramOptions{SourcePreamble: preamble})
  if err != nil {
    t.Fatalf("LoadProgram failed: %v", err)
  }
  if prog == nil {
    t.Fatalf("LoadProgram returned nil program: %v", diags)
  }
  defer func() { _ = prog.Close() }()

  correct := prog.NewSourceMapCorrector()
  mapPath := filepath.Join(dir, "dist", "index.js.map")

  withContent := `{"version":3,"file":"index.js","sourceRoot":"","sources":["../index.ts"],"names":[],"mappings":"AAAA;AACA","sourcesContent":["// banner\nexport const answer = 42;\n"]}`
  corrected, err := correct(mapPath, withContent)
  if err != nil {
    t.Fatalf("correct(withContent) failed: %v", err)
  }
  var decoded struct {
    Mappings       string    `json:"mappings"`
    SourcesContent []*string `json:"sourcesContent"`
  }
  if err := json.Unmarshal([]byte(corrected), &decoded); err != nil {
    t.Fatalf("unmarshal corrected map: %v", err)
  }
  if len(decoded.SourcesContent) != 1 || decoded.SourcesContent[0] == nil {
    t.Fatalf("expected 1 non-null sourcesContent entry, got %#v", decoded.SourcesContent)
  }
  if got := *decoded.SourcesContent[0]; got != authored {
    t.Errorf("sourcesContent[0] = %q, want %q", got, authored)
  }
  if decoded.Mappings != ";AAAA" {
    t.Errorf("mappings = %q, want %q", decoded.Mappings, ";AAAA")
  }

  withoutContent := `{"version":3,"file":"index.js","sourceRoot":"","sources":["../index.ts"],"names":[],"mappings":"AAAA;AACA"}`
  correctedNoContent, err := correct(mapPath, withoutContent)
  if err != nil {
    t.Fatalf("correct(withoutContent) failed: %v", err)
  }
  var decodedNoContent map[string]any
  if err := json.Unmarshal([]byte(correctedNoContent), &decodedNoContent); err != nil {
    t.Fatalf("unmarshal correctedNoContent: %v", err)
  }
  if _, present := decodedNoContent["sourcesContent"]; present {
    t.Errorf("unexpected sourcesContent added to map without sourcesContent")
  }
  if got := decodedNoContent["mappings"]; got != ";AAAA" {
    t.Errorf("mappings without sourcesContent = %v, want %q", got, ";AAAA")
  }

  cases := []struct {
    name     string
    text     string
    wantLine int
    wantCol  int
  }{
    {name: "ascii", text: "abc", wantLine: 0, wantCol: 3},
    {name: "crlf", text: "a\r\nb", wantLine: 1, wantCol: 1},
    {name: "cr_and_lf", text: "a\rb\nc", wantLine: 2, wantCol: 1},
    {name: "unicode_line_separators", text: "a\u2028b\u2029cd", wantLine: 2, wantCol: 2},
    {name: "surrogate_pair", text: "line1\n😀x", wantLine: 1, wantCol: 3},
  }
  for _, tc := range cases {
    line, col := sourceMapPosition(tc.text)
    if line != tc.wantLine || col != tc.wantCol {
      t.Errorf("sourceMapPosition(%s) = (%d, %d), want (%d, %d)", tc.name, line, col, tc.wantLine, tc.wantCol)
    }
  }

  allocs := testing.AllocsPerRun(50, func() {
    _, _ = sourceMapPosition("line1\r\nhello 😀 world")
  })
  if allocs != 0 {
    t.Errorf("sourceMapPosition allocated %.0f times per call, want 0", allocs)
  }
}
