package linthost

import (
  "encoding/json"
  "os"
  "path/filepath"
  "testing"
)

// TestLSPEditorBufferReachesEverySpelling verifies unsaved text reaches the
// Program when the editor names the file through a link, and leaves with the
// buffer (#2391).
//
// The overlay compares spellings. A buffer under the editor's path alone was
// invisible to a Program that read the file under its own path.
//
//  1. Ask for diagnostics through the project's own path and through a link to
//     its root, with a buffer that is open before the first Program loads.
//  2. Discard the buffer, open the same text again, change it, and discard it.
//  3. Run a fix command between two requests that hold a buffer, then discard.
//
// @evidence contracts/testing.md#behavioral-verification The resident request handler receives the buffers an editor sends, and the returned diagnostics follow them.
// @evidence contracts/testing.md#independent-expectations Only the saved text has a `var`, so its finding shows which text the Program read.
// @evidence contracts/testing.md#distinguishing-cases The linked spelling differs from the direct one in the path alone; a repeated discarded text separates a kept record from a kept buffer, and a command separates a restored buffer from a leaked one.
// @evidence contracts/testing.md#execution-ownership In-process requests over a temporary project and one directory link; no editor or daemon starts.
func TestLSPEditorBufferReachesEverySpelling(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  for _, linked := range []bool{false, true} {
    name := "direct"
    if linked {
      name = "linked"
    }
    t.Run(name, func(t *testing.T) {
      root := writeIncludedProject(t, map[string]string{"main.ts": "export var main = 1;\n"})
      seedLintRules(t, root, map[string]string{"no-var": "error"})
      opened := root
      if linked {
        opened = filepath.Join(t.TempDir(), "alias")
        linkWorkspaceDirectory(t, opened, root)
        t.Cleanup(func() { _ = os.Remove(opened) })
      }
      installResidentEditor(t)
      base := &lspCommandOptions{cwd: root, tsconfig: "tsconfig.json", pluginsJSON: lintManifest(t)}
      uri := lintTestFileURI(t, filepath.Join(opened, "src", "main.ts"))
      argument, err := json.Marshal([]string{uri})
      if err != nil {
        t.Fatal(err)
      }
      for _, step := range []struct {
        name, text string
        fix        bool
        findings   int
      }{
        {name: "a buffer before the first load", text: "export const main = 1;\n"},
        {name: "the buffer discarded", findings: 1},
        {name: "the same text again", text: "export const main = 1;\n"},
        {name: "another text", text: "export var one = 1;\nexport var two = 2;\n", findings: 2},
        {name: "that text discarded", findings: 1},
        {name: "a buffer around a command", text: "export const main = 2;\n", fix: true},
        {name: "the command's buffer discarded", findings: 1},
      } {
        var overlays []serveOverlay
        if step.text != "" {
          overlays = []serveOverlay{{URI: uri, Text: step.text}}
        }
        requests := []serveLSPRequest{{Verb: "lsp-diagnostics", URI: uri, Overlays: overlays}}
        if step.fix {
          requests = append(requests,
            serveLSPRequest{Verb: "lsp-execute-command", Command: commandLintFixAll, ArgumentsJSON: string(argument), Overlays: overlays},
            requests[0])
        }
        for _, request := range requests {
          response := sendEditorRequest(t, base, request)
          if response.Code != 0 {
            t.Fatalf("%s: %s code %d: %s", step.name, request.Verb, response.Code, response.Error)
          }
          if request.Verb != "lsp-diagnostics" {
            continue
          }
          var result lspDiagnosticsResult
          if err := json.Unmarshal(response.Result, &result); err != nil {
            t.Fatal(err)
          }
          if len(result.Document) != step.findings {
            t.Fatalf("%s: %d findings, want %d: %#v", step.name, len(result.Document), step.findings, result.Document)
          }
        }
      }
    })
  }
}
