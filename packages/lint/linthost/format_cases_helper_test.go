package linthost

import (
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimparser "github.com/microsoft/typescript-go/shim/parser"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// formatCase is one source text that a whole format configuration decides.
type formatCase struct {
  name string
  // ext is the source extension, ".ts" when empty.
  ext string
  src string
  // want is the formatted text. Empty means the source stays as written.
  want string
}

// assertFormatCases formats every case in memory with the engine and the passes
// of the format command, and compares the text with the expectation. Formatting
// the settled text again must change nothing.
func assertFormatCases(t *testing.T, format map[string]any, cases []formatCase) {
  t.Helper()
  runBesideOthers(t)
  rules, err := parseExternalConfigStore(map[string]any{"format": format}, "/project")
  if err != nil {
    t.Fatal(err)
  }
  formatter := newMemoryFormatter(t, rules, "/project")
  for _, c := range cases {
    t.Run(c.name, func(t *testing.T) {
      path := "/project/main" + c.ext
      if c.ext == "" {
        path += ".ts"
      }
      want := c.want
      if want == "" {
        want = c.src
      }
      got := formatInMemory(t, formatter, path, c.src)
      if got.text != want {
        t.Fatalf("formatted text mismatch:\nwant %q\ngot  %q", want, got.text)
      }
      if got.edits == 0 {
        return
      }
      if again := formatInMemory(t, formatter, path, want); again.text != want {
        t.Fatalf("a second format changed the text:\nwant %q\ngot  %q", want, again.text)
      }
    })
  }
}

// newMemoryFormatter returns the formatter that a format command in cwd uses for
// one file. The rules must be built-in ones, which need nothing but that file.
func newMemoryFormatter(t *testing.T, rules RuleResolver, cwd string) fileFormatter {
  t.Helper()
  engine, err := newFormatEngine(rules, cwd)
  if err != nil {
    t.Fatal(err)
  }
  if !engine.formatsAlone() {
    t.Fatal("these rules format a project, not a file alone")
  }
  return fileFormatter{engine: engine, currentDirectory: cwd, cycle: &cycleMemo{}}
}

// formatInMemory formats one valid text and requires that it settles.
func formatInMemory(t *testing.T, formatter fileFormatter, path, text string) formattedSource {
  t.Helper()
  file := parseSourceText(t, path, text)
  if len(file.Diagnostics()) != 0 {
    t.Fatalf("the source has a syntax error: %q", text)
  }
  result := formatter.format(file)
  if result.unsettled != nil || result.corrupted != nil || len(result.failures) != 0 {
    t.Fatalf("format did not settle: unsettled=%+v corrupted=%+v failures=%s text=%q",
      result.unsettled, result.corrupted, ruleFailureReport(result.failures), result.text)
  }
  return result
}

// parseSourceText parses text under the grammar its path selects.
func parseSourceText(t *testing.T, path, text string) *shimast.SourceFile {
  t.Helper()
  file := shimparser.ParseSourceFile(shimast.SourceFileParseOptions{
    FileName: shimtspath.RootedFilePathFromAbsolute(path),
  }, text, scriptKindForPath(path))
  if file == nil {
    t.Fatal("the parser returned no source file")
  }
  return file
}
