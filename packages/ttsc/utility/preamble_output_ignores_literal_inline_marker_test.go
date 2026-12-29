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
// map trailer on the final line when inlineSourceMap is enabled, and never
// fails or mutates string literals or non-trailer comments containing the
// marker substring.
//
//  1. Pass JS text containing the inline source-map marker inside a string
//     literal and on a non-final line to shiftPreambleInlineMap; require no
//     error and unchanged output.
//  2. Load a minimal real Program with inlineSourceMap disabled and a source
//     preamble comment; pass emitted JS whose final line literally starts with
//     the inline source-map marker and invalid base64 to newPreambleOutputWriter
//     and require it to succeed without attempting inline map decoding.
//  3. Load the same Program with inlineSourceMap enabled and verify a real
//     trailing inline source map is shifted while a literal string marker is
//     untouched.
//
// @evidence contracts/testing.md#behavioral-verification Exercises shiftPreambleInlineMap and newPreambleOutputWriter directly over authored strings and minimal real Programs.
// @evidence contracts/testing.md#independent-expectations Expected unchanged string literals, error-free emit when inlineSourceMap is off, and shifted VLQ rows when on come directly from the source-map trailer contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes a string-literal marker, a mid-file marker, a final-line marker with inlineSourceMap disabled, and a genuine final-line trailer with inlineSourceMap enabled.
// @evidence contracts/testing.md#execution-ownership In-package Go unit test using t.TempDir and in-process Programs with no subprocesses.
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

  runWriter := func(inlineSourceMap bool, body string) (string, error) {
    t.Helper()
    dir := t.TempDir()
    inlineFlag := "false"
    if inlineSourceMap {
      inlineFlag = "true"
    }
    tsconfig := `{"compilerOptions":{"strict":true,"target":"es2022","module":"esnext","outDir":"dist","inlineSourceMap":` + inlineFlag + `,"types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`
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
    writer, finish := newPreambleOutputWriter(prog)
    outFile := filepath.Join(dir, "dist", "index.js")
    if err := writer(shimtspath.ToRootedFilePath(outFile, prog.TSProgram.GetCurrentDirectory()), body, nil); err != nil {
      return "", err
    }
    if err := finish(); err != nil {
      return "", err
    }
    written, err := os.ReadFile(outFile)
    if err != nil {
      t.Fatal(err)
    }
    return string(written), nil
  }

  // When inlineSourceMap is false, even a final line starting with the marker
  // is ordinary output text and must not be decoded or rejected.
  rawFinalLine := "export const a = 1;\n" + marker + "not-base64!\n"
  gotDisabled, err := runWriter(false, rawFinalLine)
  if err != nil {
    t.Fatalf("inlineSourceMap=false rejected literal final-line marker: %v", err)
  }
  if gotDisabled != "// banner\n"+rawFinalLine {
    t.Fatalf("inlineSourceMap=false altered output unexpectedly: %q", gotDisabled)
  }

  // When inlineSourceMap is true, a genuine final-line trailer IS shifted.
  const rawMap = `{"version":3,"file":"index.js","sources":["../src/index.ts"],"names":[],"mappings":"AAAA"}`
  withTrailer := "export const a = 1;\n" + marker + base64.StdEncoding.EncodeToString([]byte(rawMap)) + "\n"
  gotEnabled, err := runWriter(true, withTrailer)
  if err != nil {
    t.Fatalf("inlineSourceMap=true failed on valid trailer: %v", err)
  }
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
