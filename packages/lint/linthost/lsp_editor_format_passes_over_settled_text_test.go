package linthost

import (
  "encoding/json"
  "path/filepath"
  "testing"
)

// TestLSPEditorFormatPassesOverSettledText verifies the editor daemon does not
// parse a document again whose text it already formatted.
//
//  1. Format an unsaved text: one parse for the text and one for its edit.
//  2. Format the result, as format-on-save does. It takes no parse and no edit.
//  3. Change the editor's tab size. The same text is parsed again.
//
// @evidence contracts/testing.md#behavioral-verification The resident handler answers each lsp-execute-command, and the command work record counts the parses behind the answer.
// @evidence contracts/testing.md#independent-expectations The authored text states the edit. One edit needs one more parse, and a text the daemon returned needs none.
// @evidence contracts/testing.md#distinguishing-cases The returned text differs from the first one in its last byte only. The changed setting keeps the text and voids the answer.
// @evidence contracts/testing.md#execution-ownership Calls the resident command handler in process on one small project. No language-server process is started.
func TestLSPEditorFormatPassesOverSettledText(t *testing.T) {
  const dirty, settled = "if (a) {\n  b();\n}\nconst c = 1\n", "if (a) {\n  b();\n}\nconst c = 1;\n"
  root := seedLintProject(t, dirty)
  // The editor settings hold only where the config has no format block.
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  settings := filepath.Join(root, ".vscode", "settings.json")
  writeFile(t, settings, `{"editor.tabSize":2}`)
  installResidentEditor(t)
  work, previous := &lspCommandWork{}, commandWork
  commandWork = work
  t.Cleanup(func() { commandWork = previous })

  base := &lspCommandOptions{cwd: root, tsconfig: "tsconfig.json", pluginsJSON: lintManifest(t)}
  uri := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  args, err := json.Marshal([]string{uri})
  if err != nil {
    t.Fatal(err)
  }
  format := func(step, content string, parses int, edits bool) {
    t.Helper()
    *work = lspCommandWork{}
    resp := sendEditorRequest(t, base, serveLSPRequest{
      Verb: "lsp-execute-command", Command: commandFormatDocument, ArgumentsJSON: string(args),
      Content: content, HasContent: true,
    })
    if resp.Code != 0 {
      t.Fatalf("%s: code %d: %s", step, resp.Code, resp.Error)
    }
    var edit lspWorkspaceEdit
    if err := json.Unmarshal(resp.Result, &edit); err != nil {
      t.Fatal(err)
    }
    if got := len(edit.Changes[uri]) != 0; got != edits {
      t.Fatalf("%s: edit %+v, want one: %t", step, edit, edits)
    }
    if len(work.Parsed) != parses || work.Loads != 0 {
      t.Fatalf("%s: work %+v, want %d parses", step, *work, parses)
    }
  }

  format("unsaved text", dirty, 2, true)
  format("its result", settled, 0, false)
  writeFile(t, settings, `{"editor.tabSize":4}`)
  format("another tab size", settled, 2, true)
}
