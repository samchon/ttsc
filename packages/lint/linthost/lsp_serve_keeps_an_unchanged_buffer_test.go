package linthost

import (
  "encoding/json"
  "path/filepath"
  "testing"
)

// TestLSPServeKeepsAnUnchangedBuffer verifies a client may name an unsaved
// document whose text it sent before, and what the daemon does without it.
//
//  1. Send an unsaved text, then name the document alone, also while another
//     document changes.
//  2. Leave the document out, which means it was saved or closed.
//  3. Name it again without its text and require a failure that says so, that
//     the daemon does not claim to hold it, and that a change reported by the
//     same request still counts.
//  4. Send the text again.
//
// @evidence contracts/testing.md#behavioral-verification The resident request handler answers over real Programs, and the returned findings follow the text it used.
// @evidence contracts/testing.md#independent-expectations Only a text with `var` has a finding, so the count of each request names the text the Program read.
// @evidence contracts/testing.md#distinguishing-cases A named document and an omitted one differ in one field, and the saved text gives the other count. The failed request carries the only report of the sibling's change.
// @evidence contracts/testing.md#execution-ownership In-process requests over a temporary project; no editor or daemon starts.
func TestLSPServeKeepsAnUnchangedBuffer(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  root := writeIncludedProject(t, map[string]string{
    "main.ts":    "export var main = 1;\n",
    "sibling.ts": "export const sibling = 1;\n",
  })
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  installResidentEditor(t)
  base := &lspCommandOptions{cwd: root, tsconfig: "tsconfig.json", pluginsJSON: lintManifest(t)}
  main := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  siblingPath := filepath.Join(root, "src", "sibling.ts")
  sibling := lintTestFileURI(t, siblingPath)
  clean := serveOverlay{URI: main, Text: "export const main = 1;\n"}
  for _, step := range []struct {
    name     string
    request  serveLSPRequest
    findings int
    failed   bool
  }{
    {name: "a new text", request: serveLSPRequest{URI: main, Overlays: []serveOverlay{clean}}},
    {name: "the text by name", request: serveLSPRequest{URI: main, HeldOverlays: []string{main}}},
    {name: "the text by name beside another", request: serveLSPRequest{URI: sibling, Overlays: []serveOverlay{{URI: sibling, Text: "export var sibling = 1;\n"}}, HeldOverlays: []string{main}}, findings: 1},
    {name: "both by name", request: serveLSPRequest{URI: main, HeldOverlays: []string{main, sibling, "untitled:new"}}},
    {name: "neither", request: serveLSPRequest{URI: main}, findings: 1},
    {name: "a text that is gone", request: serveLSPRequest{URI: main, HeldOverlays: []string{main}, Changed: []string{sibling}}, failed: true},
    {name: "the change that came with it", request: serveLSPRequest{URI: sibling}, findings: 1},
    {name: "the text again", request: serveLSPRequest{URI: main, Overlays: []serveOverlay{clean}}},
  } {
    if step.failed {
      writeFile(t, siblingPath, "export var sibling = 2;\n")
    }
    step.request.Verb = "lsp-diagnostics"
    response := sendEditorRequest(t, base, step.request)
    named := len(step.request.Overlays)+len(step.request.HeldOverlays) > 0
    if response.KeepsOverlays != (named && !step.failed) {
      t.Fatalf("%s: keepsOverlays = %v", step.name, response.KeepsOverlays)
    }
    if step.failed {
      if response.Code != 2 || response.Error != "@ttsc/lint lsp-serve: the request names an unsaved document whose text was never sent" {
        t.Fatalf("%s: code %d, error %q", step.name, response.Code, response.Error)
      }
      continue
    }
    var result lspDiagnosticsResult
    if response.Code != 0 || json.Unmarshal(response.Result, &result) != nil || len(result.Document) != step.findings {
      t.Fatalf("%s: code %d, error %q, findings %#v, want %d", step.name, response.Code, response.Error, result.Document, step.findings)
    }
  }
}
