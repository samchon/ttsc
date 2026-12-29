package lspserver

import (
  "slices"
  "testing"
)

// TestLSPCompletionHintsLongestTriggerWins pins the rule that makes a hint
// corpus layerable.
//
// A plugin publishes broad and narrow triggers at once — `@`, `@evidence `,
// `@evidence docs/spec.md#` — because it cannot ask a question per keystroke and
// so describes the selected positions up front. These nested matches begin at
// the same occurrence, where the longest wins; different occurrences also have
// a nearest-trigger policy that this fixture does not exercise.
// Without that, typing `@evidence docs/spec.md#pri` would offer tag names,
// document paths, and anchors together, and the narrow corpus the user actually
// wants would be buried under the broad one that also matches.
//
//  1. Publish three nested triggers.
//  2. Ask at a cursor inside the narrowest.
//  3. Assert only the narrowest answers, and that the filter is the text after
//     it rather than the whole line.
//
// @evidence contracts/testing.md#behavioral-verification At a cursor inside the narrowest of three nested triggers only the narrowest hint answers, and its filter is the text after that trigger.
// @evidence contracts/testing.md#independent-expectations The expected items and filter are literals for the published nested triggers.
// @evidence contracts/testing.md#distinguishing-cases Broad, middle and narrow triggers all match the same line, so a matcher that merged them would offer all three.
// @evidence contracts/testing.md#execution-ownership Directly supplies an authored hint corpus and four line prefixes to matchCompletionHints with inJSDoc=true in this process. Literal ordered Insert strings and filters are observed; other item fields, native scope classification, and request publication are not asserted. It substitutes no seam, creates no directory, resolves no sidecar, and starts no Program, process, consumer, or editor connection.
func TestLSPCompletionHintsLongestTriggerWins(t *testing.T) {
  hints := []LSPCompletionHint{
    {Scope: "jsdoc", After: "@", Items: []LSPCompletionItem{{Insert: "evidence"}}},
    {Scope: "jsdoc", After: "@evidence ", Items: []LSPCompletionItem{{Insert: "docs/spec.md"}}},
    {Scope: "jsdoc", After: "@evidence docs/spec.md#", Items: []LSPCompletionItem{
      {Insert: "pricing"},
      {Insert: "refunds"},
    }},
  }

  cases := []struct {
    line   string
    want   []string
    filter string
  }{
    {" * @evi", []string{"evidence"}, "evi"},
    {" * @evidence docs/sp", []string{"docs/spec.md"}, "docs/sp"},
    {" * @evidence docs/spec.md#pri", []string{"pricing", "refunds"}, "pri"},
    // The boundary that makes the filter meaningful: at the trigger's own edge
    // the filter is empty and everything is offered.
    {" * @evidence docs/spec.md#", []string{"pricing", "refunds"}, ""},
  }
  for _, entry := range cases {
    items, filter := matchCompletionHints(hints, entry.line, true)
    got := inserts(items)
    if !slices.Equal(got, entry.want) {
      t.Errorf("line %q offered %v, want %v", entry.line, got, entry.want)
    }
    if filter != entry.filter {
      t.Errorf("line %q filtered on %q, want %q", entry.line, filter, entry.filter)
    }
  }
}
