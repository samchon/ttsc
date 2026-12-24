package linthost

import (
  "reflect"
  "testing"

  "github.com/samchon/ttsc/packages/lint/rule"
)

// TestContribAdapterToInternalTextEditsRoundTripsThreeEdits verifies the
// rule.TextEdit to linthost.TextEdit conversion at
// contrib_adapter.go::toInternalTextEdits.
//
// The adapter copies contributor edit fields into the engine's edit records.
// Three distinct edits expose truncation, reordering and field loss in this
// conversion without relying on a contributor process or an applied rewrite.
//
// 1. Build a rule.TextEdit slice with three distinct, non-overlapping edits.
// 2. Call `toInternalTextEdits` directly.
// 3. Assert each field round-trips and order is preserved.
// 4. Report the same edits as two suggestions at a node and at a range. Assert
// both findings keep the titles, the order and all edits, and no automatic fix.
//
// @evidence contracts/testing.md#behavioral-verification Actual adapter conversion preserves all Pos, End and Text fields and original order for three authored public edits, including a zero-width insertion, and contextReporter carries them inside titled suggestions into collected findings.
// @evidence contracts/testing.md#independent-expectations Literal 0..1 a, 5..7 bc and 12..12 insert inputs define each expected converted edit independently of the converter; every field and cardinality is compared.
// @evidence contracts/testing.md#distinguishing-cases Distinct coordinates and replacements distinguish reorder, truncation and field loss; zero-width insertion contrasts with replacements, and sibling nil/empty units own absence behavior.
// @evidence contracts/testing.md#execution-ownership The actual public-to-internal conversion executes directly in-process; no native contributor producer, CLI invocation, installation or repository inspection supplies the result.
func TestContribAdapterToInternalTextEditsRoundTripsThreeEdits(t *testing.T) {
  input := []rule.TextEdit{
    {Pos: 0, End: 1, Text: "a"},
    {Pos: 5, End: 7, Text: "bc"},
    {Pos: 12, End: 12, Text: "insert"},
  }
  got := toInternalTextEdits(input)
  if len(got) != len(input) {
    t.Fatalf("length mismatch: want %d, got %d", len(input), len(got))
  }
  for i, edit := range input {
    if got[i].Pos != edit.Pos || got[i].End != edit.End || got[i].Text != edit.Text {
      t.Fatalf("edit[%d] mismatch: want %+v, got %+v", i, edit, got[i])
    }
  }

  file := parseTS(t, "let value = 1;\n")
  findings := []*Finding{}
  reporter := contextReporter{ctx: &Context{
    File:     file,
    Severity: SeverityError,
    rule:     noVar{},
    collect:  func(finding *Finding) { findings = append(findings, finding) },
  }}
  choices := []rule.Suggestion{
    {Title: "first", Edits: input[:2]},
    {Title: "second", Edits: input[2:]},
  }
  reporter.ReportSuggestion(file.Statements.Nodes[0], "node", choices...)
  reporter.ReportRangeSuggestion(4, 9, "range", choices...)
  want := []Suggestion{
    {Title: "first", Edits: []TextEdit{{Pos: 0, End: 1, Text: "a"}, {Pos: 5, End: 7, Text: "bc"}}},
    {Title: "second", Edits: []TextEdit{{Pos: 12, End: 12, Text: "insert"}}},
  }
  if len(findings) != 2 {
    t.Fatalf("%d findings, want 2", len(findings))
  }
  for i, report := range []struct {
    message  string
    pos, end int
  }{{"node", 0, 14}, {"range", 4, 9}} {
    finding := findings[i]
    if finding.Message != report.message || finding.Pos != report.pos || finding.End != report.end ||
      finding.Fix != nil || !reflect.DeepEqual(finding.Suggestions, want) {
      t.Errorf("suggestions of the %s report arrive as %+v", report.message, finding)
    }
  }
}
