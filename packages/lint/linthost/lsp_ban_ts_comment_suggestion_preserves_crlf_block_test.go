package linthost

import (
  "path/filepath"
  "testing"
)

// TestLSPBanTsCommentSuggestionPreservesCRLFBlock verifies quickfix.ttsc
// rewrites only the directive inside a block comment above a real type error.
//
// The directive stands on the last line of a block whose lines end in CRLF, so a
// fix that writes the comment again would lose the header or its line ends.
//
//  1. Ask for the quick fixes of the directive's line.
//  2. Require the one suggestion with its title, kind and command.
//  3. Execute it, and require the text with the other directive alone.
//
// @evidence contracts/testing.md#behavioral-verification Fingerprint-bound quickfix changes only ts-ignore to ts-expect-error in a CRLF block above a real type error.
// @evidence contracts/testing.md#independent-expectations Authored complete CRLF text retains the header, description, erroneous assignment and stringify call; literal title and command independently constrain discovery.
// @evidence contracts/testing.md#distinguishing-cases A block directive with a description and CRLF detects whole-comment or line-ending replacement; the suggestion-only fix-all host owns automatic-application rejection.
// @evidence contracts/testing.md#execution-ownership The native parser, comment-rule walk and LSP dispatch execute in the Go unit process against disposable JSON configuration. This source-only rule does not request a checker, and the authored erroneous assignment is not semantically checked by this entry; no external TypeScript compiler is run.
func TestLSPBanTsCommentSuggestionPreservesCRLFBlock(t *testing.T) {
  source := "/* header\r\n * @ts-ignore: Preserve this description */\r\nconst value: number = \"wrong\";\r\nJSON.stringify(value);\r\n"
  root := seedLintProject(t, source)
  seedLintConfig(t, root, map[string]any{
    "rules": map[string]any{"typescript/ban-ts-comment": "error"},
  })
  uri := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  actions := runLSPCodeActionsForRangeForTest(
    t,
    root,
    uri,
    `{"start":{"line":1,"character":0},"end":{"line":1,"character":80}}`,
    `{"only":["quickfix"]}`,
  )
  if len(actions) != 1 || actions[0].Command == nil {
    t.Fatalf("quick-fix actions = %#v", actions)
  }
  action := actions[0]
  if action.Title != "Replace \"@ts-ignore\" with \"@ts-expect-error\"." ||
    action.Kind != "quickfix.ttsc" || action.Command.Command != commandLintApplySuggestion {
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
  expected := "/* header\r\n * @ts-expect-error: Preserve this description */\r\nconst value: number = \"wrong\";\r\nJSON.stringify(value);\r\n"
  if rewritten != expected {
    t.Fatalf("quick-fix source mismatch:\nwant %q\ngot  %q", expected, rewritten)
  }
}
