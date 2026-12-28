package linthost

import (
  "path/filepath"
  "slices"
  "testing"
)

// TestLSPExecuteCommandAppliesUTF16EditAfterNonBMPPrefix verifies that the edits
// of the commands are right for an editor when a character of two UTF-16 units
// stands before them.
//
// LSP counts columns in UTF-16 units. A host that counted runes or bytes would
// make the editor replace the text beside the one it means.
//
//  1. Seed a project with a `var` and a needless `await` behind an emoji.
//  2. Fix the document and require every other character to stay.
//  3. Take the suggestion on the `await`, which edits that word alone, and
//     require its columns.
//
// @evidence contracts/testing.md#behavioral-verification Fix-all changes only var, and the suggestion answers with one edit whose range covers the await keyword behind the emoji.
// @evidence contracts/testing.md#independent-expectations The fixed text is authored. The columns 11 to 16 are counted by hand, with two units for the emoji; runes give 10 to 15 and bytes 13 to 18.
// @evidence contracts/testing.md#distinguishing-cases Fix-all replaces the whole document, so its range ends in no column that an emoji can move. The suggestion returns a part of a line.
// @evidence contracts/testing.md#execution-ownership Real command dispatch runs in the Go unit process over a temporary project, without an editor.
func TestLSPExecuteCommandAppliesUTF16EditAfterNonBMPPrefix(t *testing.T) {
  source := "async function run(): Promise<void> {\n  /* 😀 */ await 0; var legacy = 1;\n  JSON.stringify(legacy);\n}\nvoid run();\n"
  root := seedLintProject(t, source)
  seedLintRules(t, root, map[string]string{"no-var": "error", "typescript/await-thenable": "error"})
  uri := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))

  want := "async function run(): Promise<void> {\n  /* 😀 */ await 0; let legacy = 1;\n  JSON.stringify(legacy);\n}\nvoid run();\n"
  if got := executeLSPCommandAppliedTextForTest(t, root, uri, commandLintFixAll, source); got != want {
    t.Errorf("fix-all behind an emoji:\nwant %q\ngot  %q", want, got)
  }

  actions := runLSPCodeActionsForRangeForTest(t, root, uri,
    `{"start":{"line":1,"character":11},"end":{"line":1,"character":16}}`, `{"only":["quickfix"]}`)
  if len(actions) != 1 || actions[0].Command == nil {
    t.Fatalf("quick-fix actions = %#v", actions)
  }
  command := actions[0].Command
  edit := executeLSPCommandEditWithArgumentsForTest(t, root, command.Command, command.Arguments, lintManifest(t))
  keyword := []lspTextEdit{{Range: lspRange{Start: lspPosition{Line: 1, Character: 11}, End: lspPosition{Line: 1, Character: 16}}}}
  if edit == nil || !slices.Equal(edit.Changes[uri], keyword) {
    t.Errorf("the suggestion behind an emoji edits %#v, want %#v", edit, keyword)
  }
}
