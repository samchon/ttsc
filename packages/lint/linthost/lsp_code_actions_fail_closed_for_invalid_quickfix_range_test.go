package linthost

import (
  "path/filepath"
  "testing"
)

// TestLSPCodeActionsFailClosedForInvalidQuickfixRange verifies an editor
// selection is mandatory before the sidecar exposes opt-in source edits.
//
//  1. Pin closed-open overlap behavior at a diagnostic's start and end, and at a
//     diagnostic without a width.
//  2. Seed a file with a valid switch suggestion.
//  3. Require the suggestion for a range on the switch.
//  4. Request quick fixes with missing, malformed, incomplete, reversed, and
//     non-overlapping ranges, including omitted position fields.
//  5. Require every such request to return no actions rather than file-wide edits.
//
// @evidence contracts/testing.md#behavioral-verification Range parsing and quickfix discovery distinguish closed-open start/inside/end overlap and missing, malformed, reversed, incomplete or non-overlapping selections; invalid requests yield no action.
// @evidence contracts/testing.md#independent-expectations Literal cursor overlap booleans come from closed-open LSP ranges. Empty action arrays follow the explicit admission contract, independently of diagnostic position calculation.
// @evidence contracts/testing.md#distinguishing-cases Cursor positions at a diagnostic's start and inside it must overlap while the end position must not; an empty diagnostic overlaps a cursor at it and a selection from or around it, and neither a cursor before it nor a selection that ends there; nine malformed or structurally incomplete range strings (empty, empty object, broken JSON, missing end, missing line or character fields, reversed) must both fail parseRequestedLSPRange and yield no quick fixes, and one structurally valid range that does not overlap the finding must also yield none. The same project returns its one action for a range on the switch, so an implementation that always returns nothing fails.
// @evidence contracts/testing.md#execution-ownership Calls lspRangesOverlap and parseRequestedLSPRange directly and run lsp-code-actions in process for the overlapping and each malformed or non-overlapping range over one temporary project; no editor or built host is started.
func TestLSPCodeActionsFailClosedForInvalidQuickfixRange(t *testing.T) {
  diagnosticRange := lspRange{
    Start: lspPosition{Line: 2, Character: 3},
    End:   lspPosition{Line: 2, Character: 8},
  }
  for _, tc := range []struct {
    name string
    at   lspPosition
    want bool
  }{
    {name: "start", at: diagnosticRange.Start, want: true},
    {name: "inside", at: lspPosition{Line: 2, Character: 5}, want: true},
    {name: "end", at: diagnosticRange.End, want: false},
  } {
    cursor := lspRange{Start: tc.at, End: tc.at}
    if got := lspRangesOverlap(cursor, diagnosticRange); got != tc.want {
      t.Fatalf("cursor %s overlap: want %v, got %v", tc.name, tc.want, got)
    }
  }
  // A finding at the end of a document has no width.
  for _, tc := range []struct {
    name      string
    requested lspRange
    want      bool
  }{
    {name: "a cursor there", requested: lspRange{Start: diagnosticRange.End, End: diagnosticRange.End}, want: true},
    {name: "a cursor before it", requested: lspRange{Start: diagnosticRange.Start, End: diagnosticRange.Start}, want: false},
    {name: "a selection from it", requested: lspRange{Start: diagnosticRange.End, End: lspPosition{Line: 3}}, want: true},
    {name: "a selection around it", requested: lspRange{Start: diagnosticRange.Start, End: lspPosition{Line: 3}}, want: true},
    {name: "a selection up to it", requested: diagnosticRange, want: false},
  } {
    empty := lspRange{Start: diagnosticRange.End, End: diagnosticRange.End}
    if got := lspRangesOverlap(tc.requested, empty); got != tc.want {
      t.Fatalf("%s overlaps an empty range: want %v, got %v", tc.name, tc.want, got)
    }
  }

  root := seedLintProject(t, `
declare const value: "left" | "right";
switch (value) { case "left": break; }
`)
  seedLintRules(t, root, map[string]string{switchExhaustivenessCheckRuleName: "error"})
  uri := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  overlapping := runLSPCodeActionsForRangeForTest(
    t,
    root,
    uri,
    `{"start":{"line":2,"character":0},"end":{"line":2,"character":37}}`,
    `{"only":["quickfix"]}`,
  )
  if len(overlapping) != 1 || overlapping[0].Command == nil ||
    overlapping[0].Command.Command != commandLintApplySuggestion {
    t.Fatalf("overlapping range returned %#v, want the suggestion", overlapping)
  }

  invalidRanges := []string{
    "",
    `{}`,
    `{broken`,
    `{"start":{"line":1,"character":0}}`,
    `{"start":{},"end":{"line":2,"character":1}}`,
    `{"start":{"line":2},"end":{"line":2,"character":1}}`,
    `{"start":{"line":2,"character":0},"end":{"character":1}}`,
    `{"start":{"line":2,"character":0},"end":{"line":2}}`,
    `{"start":{"line":2,"character":1},"end":{"line":1,"character":0}}`,
  }
  for _, rangeJSON := range invalidRanges {
    if _, ok := parseRequestedLSPRange(rangeJSON); ok {
      t.Fatalf("range %q unexpectedly parsed as valid", rangeJSON)
    }
    actions := runLSPCodeActionsForRangeForTest(
      t,
      root,
      uri,
      rangeJSON,
      `{"only":["quickfix"]}`,
    )
    if len(actions) != 0 {
      t.Fatalf("range %q unexpectedly returned quick fixes: %#v", rangeJSON, actions)
    }
  }

  nonOverlappingRange := `{"start":{"line":0,"character":0},"end":{"line":1,"character":0}}`
  if _, ok := parseRequestedLSPRange(nonOverlappingRange); !ok {
    t.Fatalf("range %q should be structurally valid", nonOverlappingRange)
  }
  actions := runLSPCodeActionsForRangeForTest(
    t,
    root,
    uri,
    nonOverlappingRange,
    `{"only":["quickfix"]}`,
  )
  if len(actions) != 0 {
    t.Fatalf("non-overlapping range unexpectedly returned quick fixes: %#v", actions)
  }
}
