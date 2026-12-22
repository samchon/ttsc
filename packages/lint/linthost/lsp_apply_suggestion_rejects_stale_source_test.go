package linthost

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestLSPApplySuggestionRejectsStaleSource verifies an old quick fix cannot be
// rebound to a newly generated finding after the document changes, and that a
// byte order mark is no change.
//
// The saved file has a mark that neither the parsed source nor the editor's
// document holds. Comparing raw bytes made every suggestion in such a file
// stale and every clean document dirty.
//
//  1. Capture a command-backed switch suggestion and its source fingerprint.
//  2. Execute it on the unchanged file and require an edit. Require the fix
//     command, which has nothing to fix, to return none.
//  3. Change an unrelated same-width character and save the document.
//  4. Execute the old action and require a null WorkspaceEdit.
//
// @evidence contracts/testing.md#behavioral-verification A captured switch action yields an edit for the unchanged marked file and none after an unrelated same-width source edit, rejecting selection rebinding to changed content.
// @evidence contracts/testing.md#independent-expectations The authored old action and explicit changed source determine the stale fingerprint boundary. A nil edit follows the fail-closed contract, independently of any newly generated action.
// @evidence contracts/testing.md#distinguishing-cases The action is executed against the file it was captured from and after one unrelated string character changes without shifting offsets. This distinguishes stale-content rejection from shifted-position rejection and from a byte order mark. The switch-exhaustiveness suggestion test compares the edits of this command path on its separate authored inputs.
// @evidence contracts/testing.md#execution-ownership Calls run lsp-code-actions and lsp-execute-command in process through the shared helpers on a temporary project and rewrites the source file between the calls; no editor or built host is started.
func TestLSPApplySuggestionRejectsStaleSource(t *testing.T) {
  source := "\uFEFF" + `const marker = "a";
declare const value: "left" | "right";
switch (value) {
  case "left":
    break;
}
void marker;
`
  root := seedLintProject(t, source)
  seedLintRules(t, root, map[string]string{switchExhaustivenessCheckRuleName: "error"})
  uri := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  action := switchExhaustivenessSuggestionActionForTest(t, root, uri, 2)
  execute := func() *lspWorkspaceEdit {
    t.Helper()
    return executeLSPCommandEditWithArgumentsForTest(
      t,
      root,
      action.Command.Command,
      action.Command.Arguments,
      lintManifest(t),
    )
  }
  if edit := execute(); edit == nil {
    t.Fatal("a byte order mark made the unchanged source stale")
  }
  if edit := executeLSPCommandEditForTest(t, root, uri, commandLintFixAll); edit != nil {
    t.Fatalf("a byte order mark alone produced an edit: %#v", edit)
  }

  changed := strings.Replace(source, `marker = "a"`, `marker = "b"`, 1)
  if changed == source || len(changed) != len(source) {
    t.Fatal("stale-source fixture must change without shifting offsets")
  }
  writeFile(t, filepath.Join(root, "src", "main.ts"), changed)
  if edit := execute(); edit != nil {
    t.Fatalf("stale suggestion returned an edit: %#v", edit)
  }
}
