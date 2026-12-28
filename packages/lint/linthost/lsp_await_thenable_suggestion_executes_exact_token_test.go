package linthost

import (
  "path/filepath"
  "testing"
)

// TestLSPAwaitThenableSuggestionExecutesExactToken verifies quickfix.ttsc
// exposes and applies only the await keyword deletion while preserving trivia.
//
// The keyword is removed from the user's text by its place, so a range that
// reaches the operand would take the comment between them.
//
//  1. Ask for the quick fixes of an await with a comment before its operand.
//  2. Require the one suggestion with its title, kind and command.
//  3. Execute it, and require the text without the keyword alone.
//
// @evidence contracts/testing.md#behavioral-verification Quickfix discovery offers the literal await-removal title and execution deletes only await, preserving the intervening comment and spacing.
// @evidence contracts/testing.md#independent-expectations The independently authored full async-function text, exact title and quickfix command specify the token deletion without observing another implementation.
// @evidence contracts/testing.md#distinguishing-cases A comment immediately after await distinguishes token-only deletion from trivia deletion; the fix-all companion rejects applying this opt-in rewrite automatically.
// @evidence contracts/testing.md#execution-ownership JSON requests, checker-backed discovery and fingerprint-bound suggestion execution call the Go host directly in one unit process; this host does not claim JavaScript microtask execution.
func TestLSPAwaitThenableSuggestionExecutesExactToken(t *testing.T) {
  source := "async function run(): Promise<void> {\n  await /* keep */ 0;\n}\nvoid run();\n"
  root := seedLintProject(t, source)
  seedLintConfig(t, root, map[string]any{
    "rules": map[string]any{"typescript/await-thenable": "error"},
  })
  uri := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  actions := runLSPCodeActionsForRangeForTest(
    t,
    root,
    uri,
    `{"start":{"line":1,"character":0},"end":{"line":1,"character":40}}`,
    `{"only":["quickfix"]}`,
  )
  if len(actions) != 1 || actions[0].Command == nil {
    t.Fatalf("quick-fix actions = %#v", actions)
  }
  action := actions[0]
  if action.Title != "Remove unnecessary `await`." || action.Kind != "quickfix.ttsc" ||
    action.Command.Command != commandLintApplySuggestion {
    t.Fatalf("unexpected quick fix = %#v", action)
  }
  edit := executeLSPCommandEditWithArgumentsForTest(
    t,
    root,
    action.Command.Command,
    action.Command.Arguments,
    lintManifest(t),
  )
  if edit == nil || len(edit.Changes) != 1 || len(edit.Changes[uri]) == 0 {
    t.Fatalf("selected suggestion returned no unique edit for %q: %#v", uri, edit)
  }
  rewritten := applyLSPWorkspaceEditForTest(t, source, edit.Changes[uri])
  expected := "async function run(): Promise<void> {\n   /* keep */ 0;\n}\nvoid run();\n"
  if rewritten != expected {
    t.Fatalf("quick-fix source mismatch:\nwant %q\ngot  %q", expected, rewritten)
  }
}
