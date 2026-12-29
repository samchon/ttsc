package diagnosticwriter

import (
  "bytes"
  "fmt"
  "regexp"
  "slices"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/diagnostics"
  "github.com/microsoft/TypeScript/tsc/internal/parser"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// TestMixedDiagnosticsHaveOneOrder verifies a report of compiler and plugin
// diagnostics reads the same whatever order they arrived in, and skips the
// entries that hold none.
//
// Plugins answer concurrently. An order left to their arrival would change the
// output of an unchanged project between two runs.
//
//  1. Report diagnostics that differ in one property each, in two orders.
//  2. Require the authored order and the count of errors, warnings aside.
//  3. Report nothing for absent entries, an absent message and an empty list.
//  4. Name a file by its full path when the directory is no rooted path.
//
// @evidence contracts/testing.md#behavioral-verification Formats real diagnostics through the exported functions and reads the marker each printed message carries.
// @evidence contracts/testing.md#independent-expectations The order of the markers and the number of errors are written in the case.
// @evidence contracts/testing.md#distinguishing-cases Category, message, chain and related information each decide between two entries equal in everything before, and one pair is equal in all.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a parsed string and a memory buffer.
func TestMixedDiagnosticsHaveOneOrder(t *testing.T) {
  file := parser.ParseSourceFile(ast.SourceFileParseOptions{
    FileName: tspath.RootedFilePathFromAbsolute("/project/main.ts"), PathKey: "/project/main.ts",
  }, "value;\n", core.ScriptKindTS)
  compiler := func(category diagnostics.Category, message string) *ast.Diagnostic {
    return ast.NewExternalDiagnostic(nil, core.TextRange{}, "", category, 1, message)
  }
  note := func(marker string) []*ast.Diagnostic {
    return []*ast.Diagnostic{ast.NewExternalDiagnostic(file, core.NewTextRange(0, 5), "", diagnostics.CategoryMessage, 1, marker)}
  }
  same := func() *ast.Diagnostic { return compiler(diagnostics.CategoryError, "<same>") }
  entries := []*ast.Diagnostic{
    nil,
    compiler(diagnostics.CategoryWarning, "<warned>"),
    compiler(diagnostics.CategoryError, "<early>"),
    same(),
    same().SetMessageChain([]*ast.Diagnostic{compiler(diagnostics.CategoryMessage, "<chain 1>")}),
    same().SetMessageChain([]*ast.Diagnostic{compiler(diagnostics.CategoryMessage, "<chain 2>")}),
    same().SetMessageChain([]*ast.Diagnostic{compiler(diagnostics.CategoryMessage, "<chain 2>")}).SetRelatedInfo(note("<related 1>")),
    same().SetMessageChain([]*ast.Diagnostic{compiler(diagnostics.CategoryMessage, "<chain 2>")}).SetRelatedInfo(note("<related 2>")),
    same().SetMessageChain([]*ast.Diagnostic{compiler(diagnostics.CategoryMessage, "<chain 2>")}).SetRelatedInfo(note("<related 2>")),
  }
  lints := []*LintDiagnostic{
    NewLintDiagnostic(file, 0, 5, 2, LintCategoryError, "<lint>"),
    nil,
    NewLintDiagnostic(file, 0, 5, 2, LintCategoryWarning, "<lint warned>"),
  }
  want := []string{
    "<warned>", "<early>", "<same>",
    "<same>", "<chain 1>",
    "<same>", "<chain 2>",
    "<same>", "<chain 2>", "<related 1>",
    "<same>", "<chain 2>", "<related 2>",
    "<same>", "<chain 2>", "<related 2>",
    "<lint warned>", "<lint>",
  }
  marker := regexp.MustCompile(`<[^>]*>`)
  for _, order := range []string{"authored", "reversed"} {
    var output bytes.Buffer
    errors := FormatMixedDiagnostics(&output, entries, lints, "/project")
    if got := marker.FindAllString(output.String(), -1); errors != 8 || !slices.Equal(got, want) {
      t.Errorf("%s order: %d errors, markers %q, want 8 and %q", order, errors, got, want)
    }
    slices.Reverse(entries)
    slices.Reverse(lints)
  }

  var absent *LintDiagnostic
  if absent.Message() != "" || absent.File() != nil {
    t.Errorf("an absent diagnostic says %q of %v", absent.Message(), absent.File())
  }
  var output bytes.Buffer
  if errors := FormatMixedDiagnostics(&output, []*ast.Diagnostic{nil}, []*LintDiagnostic{nil}, "/project"); errors != 0 {
    t.Errorf("absent entries count %d errors", errors)
  }
  FormatASTDiagnosticsWithColorAndContext(&output, nil, "/project")
  if output.Len() != 0 {
    t.Errorf("nothing was reported as %q", output.String())
  }

  located := []*ast.Diagnostic{ast.NewExternalDiagnostic(file, core.NewTextRange(0, 5), "", diagnostics.CategoryError, 1, "located")}
  for directory, name := range map[string]string{"/project": "main.ts", "project": "/project/main.ts"} {
    output.Reset()
    FormatASTDiagnosticsWithColorAndContext(&output, located, directory)
    if want := fmt.Sprintf("\x1b[96m%s\x1b[0m:", name); !bytes.HasPrefix(output.Bytes(), []byte(want)) {
      t.Errorf("in %q the file is named %q, want the prefix %q", directory, output.String(), want)
    }
  }
}
