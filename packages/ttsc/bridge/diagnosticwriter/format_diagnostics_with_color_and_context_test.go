package diagnosticwriter

import (
  "bytes"
  "strings"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/core"
  "github.com/microsoft/TypeScript/tsc/internal/diagnostics"
)

// TestFormatDiagnosticsWithColorAndContext verifies that messages and summary
// can be requested separately or together.
//
//  1. Adapt a global error and render the diagnostic alone.
//  2. Append its summary and compare with the combined entry point.
//  3. Require a warning alone to have no error summary.
//
// @evidence contracts/testing.md#behavioral-verification The public adapters render into caller-owned buffers.
// @evidence contracts/testing.md#independent-expectations The error carries the authored message and code. A warning contributes no error.
// @evidence contracts/testing.md#distinguishing-cases Empty and nonempty summaries distinguish the two severity levels.
// @evidence contracts/testing.md#execution-ownership In-process Go unit with synthetic compiler diagnostics.
func TestFormatDiagnosticsWithColorAndContext(t *testing.T) {
  options := NewFormattingOptions("/project")
  raw := []*ast.Diagnostic{ast.NewExternalDiagnostic(nil, core.TextRange{}, "Example", diagnostics.CategoryError, 4321, "example failure")}
  adapted := FromASTDiagnostics(raw)
  var parts, combined bytes.Buffer
  FormatDiagnosticsWithColorAndContext(&parts, adapted, options)
  if !strings.Contains(parts.String(), "4321") || !strings.Contains(parts.String(), "example failure") {
    t.Fatalf("diagnostic = %q", parts.String())
  }
  before := parts.Len()
  WriteErrorSummaryText(&parts, adapted, options)
  FormatASTDiagnosticsWithColorAndContext(&combined, raw, "/project")
  if parts.Len() <= before || parts.String() != combined.String() {
    t.Fatalf("parts = %q, combined = %q", parts.String(), combined.String())
  }
  parts.Reset()
  raw[0] = ast.NewExternalDiagnostic(nil, core.TextRange{}, "Example", diagnostics.CategoryWarning, 4322, "example warning")
  WriteErrorSummaryText(&parts, FromASTDiagnostics(raw), options)
  if parts.Len() != 0 {
    t.Errorf("warning summary = %q", parts.String())
  }
}
