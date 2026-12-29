package utility

import (
  "encoding/base64"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestPreambleOutputIgnoresLiteralInlineMarker verifies that preamble inline
// source-map shifting only modifies an actual compiler-emitted inline source
// map trailer anchored at the start of the final line, and never fails or
// mutates string literals or non-final comments containing the marker
// substring.
//
//  1. Pass JS text containing the inline source-map marker inside a string
//     literal and on a non-final line to shiftPreambleInlineMap; require no
//     error and unchanged output.
//  2. Load a minimal real Program with a source preamble comment; pass emitted
//     JS containing the marker inside a string literal and on a non-final line
//     to newPreambleOutputWriter and require it to prepend the preamble without
//     decoding or rejecting those non-trailer occurrences.
//  3. Pass emitted JS ending with a genuine final-line inline source map
//     trailer and verify the trailer mappings are shifted by one line.
//
// @evidence contracts/testing.md#behavioral-verification Exercises shiftPreambleInlineMap and newPreambleOutputWriter directly over authored strings and a minimal real Program.
// @evidence contracts/testing.md#independent-expectations Expected unchanged string literals, mid-file comments, and shifted VLQ rows come directly from the final-line source-map trailer contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes a string-literal marker, a mid-file marker, and a genuine final-line trailer across both direct and writer paths.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir and one in-process Program with no subprocesses.
func TestPreambleOutputIgnoresLiteralInlineMarker(t *testing.T) {
  t.Parallel()
  const marker = "//# sourceMappingURL=data:application/json;base64,"
  literalInString := "export const m = \"" + marker + "not-base64!\";\n"
  if got, err := shiftPreambleInlineMap(literalInString, preambleInsertion{lines: 1}); err != nil || got != literalInString {
    t.Fatalf("string literal marker was treated as inline map: err=%v got=%q", err, got)
  }

  midFileMarker := marker + "not-base64!\nexport const x = 1;\n"
  if got, err := shiftPreambleInlineMap(midFileMarker, preambleInsertion{lines: 1}); err != nil || got != midFileMarker {
    t.Fatalf("mid-file marker was treated as inline map: err=%v got=%q", err, got)
  }

  dir := t.TempDir()
  tsconfig := `{"compilerOptions":{"strict":true,"target":"es2022","module":"esnext","outDir":"dist","inlineSourceMap":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`
  if err := os.MkdirAll(filepath.Join(dir, "src"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(dir, "tsconfig.json"), []byte(tsconfig), 0o600); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(dir, "src", "index.ts"), []byte("export const a = 1;\n"), 0o600); err != nil {
    t.Fatal(err)
  }
  prog, _, err := driver.LoadProgram(dir, filepath.Join(dir, "tsconfig.json"), driver.LoadProgramOptions{
    SourcePreamble: "// banner\n",
    ForceEmit:      true,
  })
  if err != nil {
    t.Fatal(err)
  }
  defer prog.Close()

  writeAndRead := func(body string) string {
    t.Helper()
    writer, finish := newPreambleOutputWriter(prog)
    outFile := filepath.Join(dir, "dist", "index.js")
    if err := writer(shimtspath.ToRootedFilePath(outFile, prog.TSProgram.GetCurrentDirectory()), body, nil); err != nil {
      t.Fatalf("writer failed: %v", err)
    }
    if err := finish(); err != nil {
      t.Fatalf("finish failed: %v", err)
    }
    written, err := os.ReadFile(outFile)
    if err != nil {
      t.Fatal(err)
    }
    return string(written)
  }

  if got := writeAndRead(literalInString); got != "// banner\n"+literalInString {
    t.Fatalf("writer altered string-literal marker output: %q", got)
  }
  if got := writeAndRead(midFileMarker); got != "// banner\n"+midFileMarker {
    t.Fatalf("writer altered mid-file marker output: %q", got)
  }

  const rawMap = `{"version":3,"file":"index.js","sources":["../src/index.ts"],"names":[],"mappings":"AAAA"}`
  withTrailer := "export const a = 1;\n" + marker + base64.StdEncoding.EncodeToString([]byte(rawMap)) + "\n"
  gotEnabled := writeAndRead(withTrailer)
  parts := strings.Split(gotEnabled, marker)
  if len(parts) != 2 {
    t.Fatalf("expected single trailer, got %q", gotEnabled)
  }
  decoded, err := base64.StdEncoding.DecodeString(strings.TrimSpace(parts[1]))
  if err != nil {
    t.Fatalf("invalid base64 after shift: %v", err)
  }
  if !strings.Contains(string(decoded), `"mappings":";AAAA"`) {
    t.Fatalf("expected shifted mapping ';AAAA', got %s", string(decoded))
  }
}
