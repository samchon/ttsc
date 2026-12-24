package linthost

import (
  "encoding/json"
  "path/filepath"
  "testing"
)

// TestLSPServeFormatsADocumentByName verifies a format request may name the
// unsaved document it formats instead of carrying its text a second time.
//
//  1. Format an unsaved text named beside its overlay, then named beside the
//     overlay an earlier request brought, and require the edits of that text.
//  2. Format a document whose unsaved text is empty.
//  3. Name a document without an unsaved text and one that is no file, and
//     require a failure instead of an edit of the saved file.
//
// @evidence contracts/testing.md#behavioral-verification The resident request handler runs the format command, and its edits are applied to the text the editor shows.
// @evidence contracts/testing.md#independent-expectations The formatted texts are authored: only the missing semicolon is added, and an empty document has nothing to format.
// @evidence contracts/testing.md#distinguishing-cases The saved text lacks its semicolon too, so a command that read the disk would return an edit where none or another one is due.
// @evidence contracts/testing.md#execution-ownership In-process requests over a temporary project; no editor or daemon starts.
func TestLSPServeFormatsADocumentByName(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  root := writeIncludedProject(t, map[string]string{"main.ts": "const saved = 1\n"})
  seedLintConfig(t, root, map[string]any{"format": map[string]any{}})
  installResidentEditor(t)
  base := &lspCommandOptions{cwd: root, tsconfig: "tsconfig.json", pluginsJSON: lintManifest(t)}
  main := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  arguments, err := json.Marshal([]string{main})
  if err != nil {
    t.Fatal(err)
  }
  const unsaved = "const unsaved = 2\n"
  for _, step := range []struct {
    name    string
    request serveLSPRequest
    text    string
    want    string
    failed  bool
  }{
    {name: "a new text", request: serveLSPRequest{ContentOverlay: main, Overlays: []serveOverlay{{URI: main, Text: unsaved}}}, text: unsaved, want: "const unsaved = 2;\n"},
    {name: "a held text", request: serveLSPRequest{ContentOverlay: main, HeldOverlays: []string{main}}, text: unsaved, want: "const unsaved = 2;\n"},
    {name: "an empty text", request: serveLSPRequest{ContentOverlay: main, Overlays: []serveOverlay{{URI: main}}}},
    {name: "a saved document", request: serveLSPRequest{ContentOverlay: main}, failed: true},
    {name: "no file", request: serveLSPRequest{ContentOverlay: "untitled:new", Overlays: []serveOverlay{{URI: "untitled:new", Text: unsaved}}}, failed: true},
  } {
    step.request.Verb = "lsp-execute-command"
    step.request.Command = commandFormatDocument
    step.request.ArgumentsJSON = string(arguments)
    response := sendEditorRequest(t, base, step.request)
    if step.failed {
      if response.Code != 2 || response.Error != "@ttsc/lint lsp-serve: the request formats an unsaved document whose text was never sent" {
        t.Fatalf("%s: code %d, error %q", step.name, response.Code, response.Error)
      }
      continue
    }
    var edit lspWorkspaceEdit
    if response.Code != 0 || json.Unmarshal(response.Result, &edit) != nil {
      t.Fatalf("%s: code %d, error %q", step.name, response.Code, response.Error)
    }
    if got := applyLSPWorkspaceEditForTest(t, step.text, edit.Changes[main]); got != step.want {
      t.Fatalf("%s: formatted text = %q, want %q", step.name, got, step.want)
    }
  }
}
