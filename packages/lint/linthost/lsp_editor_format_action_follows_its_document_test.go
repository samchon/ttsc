package linthost

import (
  "encoding/json"
  "path/filepath"
  "strings"
  "testing"
)

// TestLSPEditorFormatActionFollowsItsDocument verifies the daemon decides the
// format action of each document with that document's own format defaults, with
// and without a lint config.
//
//  1. Give TypeScript four spaces and TSX two, and serve one formatted file of
//     each language in turn. Neither gets a format action.
//  2. Give TSX four spaces too. The next request offers the action for the TSX
//     file alone.
//  3. Repeat both steps in a project that gained a lint config. Two requests
//     with equal defaults share one engine.
//  4. Without a lint config, a request for lint actions alone still fails.
//  5. Configure a `format` block, then change it. Each block decides alone.
//
// @evidence contracts/testing.md#behavioral-verification Drives handleServeLSPLine over one resident daemon and reads the offered format commands of two documents while their language settings change.
// @evidence contracts/testing.md#independent-expectations The authored indentation of each file and the authored tab size of its language decide every answer.
// @evidence contracts/testing.md#distinguishing-cases Two languages with different tab sizes alternate, one setting changes under a live daemon, and a missing lint config fails the lint request only.
// @evidence contracts/testing.md#execution-ownership Calls the resident request handler in process. No language-server process is started.
func TestLSPEditorFormatActionFollowsItsDocument(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv(pluginConfigDirEnv, "")
  root := writeIncludedProject(t, map[string]string{
    "main.ts":  "export function main() {\n    return 1;\n}\n",
    "view.tsx": "export function view() {\n  return 1;\n}\n",
  })
  installResidentEditor(t)
  base := &lspCommandOptions{cwd: root, tsconfig: "tsconfig.json", pluginsJSON: lintManifest(t)}
  mainURI := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  viewURI := lintTestFileURI(t, filepath.Join(root, "src", "view.tsx"))
  settle := func(typescript string, tsx string) {
    t.Helper()
    writeFile(t, filepath.Join(root, ".vscode", "settings.json"),
      `{"[typescript]": {"editor.tabSize": `+typescript+`}, "[typescriptreact]": {"editor.tabSize": `+tsx+`}}`)
  }
  offers := func(uri string) bool {
    t.Helper()
    resp := sendEditorRequest(t, base, serveLSPRequest{
      Verb:        "lsp-code-actions",
      URI:         uri,
      ContextJSON: `{"only":["source.format"]}`,
    })
    var actions []lspCodeAction
    if resp.Code != 0 {
      t.Fatalf("code actions of %s: code=%d %s", uri, resp.Code, resp.Error)
    }
    if err := json.Unmarshal(resp.Result, &actions); err != nil {
      t.Fatal(err)
    }
    got := actionCommandsForTest(actions)
    if len(got) > 1 || (len(got) == 1 && got[0] != commandFormatDocument) {
      t.Fatalf("code actions of %s = %#v, want at most the format command", uri, got)
    }
    return len(got) == 1
  }

  for _, configured := range []bool{false, true} {
    if configured {
      seedLintRules(t, root, map[string]string{"no-var": "error"})
    } else {
      failed := sendEditorRequest(t, base, serveLSPRequest{
        Verb:        "lsp-code-actions",
        URI:         mainURI,
        ContextJSON: `{"only":["source.fixAll.ttsc"]}`,
      })
      if failed.Code != 2 || !strings.Contains(failed.Error, errNoLintConfigFile.Error()) {
        t.Fatalf("lint actions without a config: code=%d %s", failed.Code, failed.Error)
      }
    }
    settle("4", "2")
    if offers(mainURI) || offers(viewURI) {
      t.Fatalf("configured=%t: a formatted document got a format action", configured)
    }
    kept := editorLint.formatEngine
    if offers(viewURI) || (configured && (kept == nil || editorLint.formatEngine != kept)) {
      t.Fatalf("configured=%t: a repeated request built another engine", configured)
    }
    settle("4", "4")
    if !offers(viewURI) || offers(mainURI) {
      t.Fatalf("configured=%t: a new tab size did not reach its own language alone", configured)
    }
  }
  // Two `format` blocks leave the same defaults, which is none.
  for _, width := range []int{2, 4} {
    seedLintConfig(t, root, map[string]any{"format": map[string]any{"tabWidth": width}})
    if got := offers(mainURI); got != (width != 4) {
      t.Fatalf("a format block of %d columns: main.ts gets the action = %t", width, got)
    }
    if got := offers(viewURI); got != (width != 2) {
      t.Fatalf("a format block of %d columns: view.tsx gets the action = %t", width, got)
    }
  }
}
