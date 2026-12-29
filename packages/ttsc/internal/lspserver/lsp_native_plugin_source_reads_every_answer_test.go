package lspserver

import (
  "bytes"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "reflect"
  "strings"
  "testing"
  "testing/synctest"
)

// TestNativePluginSourceReadsEveryAnswer verifies what the source makes of each
// answer of four plugins that it asks in turn.
//
// One plugin works, one answers with broken JSON, one fails every command and
// has no name, and one is right about its commands and wrong about the rest. A
// source that let one of them stop the others would take the working plugin's
// features away.
//
//  1. Start a session. Require the commands, kinds and hints of the plugins that
//     answered, and one log line for each answer that was wrong.
//  2. Refresh the hints. Require one notice per cycle, no effect of an answer
//     that a newer one superseded, and an empty answer to clear the corpus.
//     Change a returned list and require the source to keep its own.
//  3. Ask for diagnostics and code actions, and require only findings of plugins
//     that answered and actions whose command belongs to their plugin.
//  4. Execute one command for each kind of answer.
//  5. Ask a source without plugins, and a plugin without a binary.
//
// @evidence contracts/testing.md#behavioral-verification The public readers return the working plugin results, and the log and the errors name each plugin that failed.
// @evidence contracts/testing.md#independent-expectations Answers and results are authored literals. The log is compared line by line with authored text up to the decoder message.
// @evidence contracts/testing.md#distinguishing-cases Four plugins fail in different ways in one session. The actions differ only in the owner of their command, and the hint cycles only in generation and answer.
// @evidence contracts/testing.md#execution-ownership The unit constructs the real source over an authored command runner. A synctest bubble joins the background refresh. No plugin process starts.
func TestNativePluginSourceReadsEveryAnswer(t *testing.T) {
  root := t.TempDir()
  config := filepath.Join(root, "tsconfig.json")
  if err := os.WriteFile(config, []byte("{}"), 0o644); err != nil {
    t.Fatal(err)
  }
  manifest, err := json.Marshal(NativePluginManifest{LSPPlugins: []NativeLSPPluginEntry{
    {Name: "@ttsc/good", Binary: "/cache/good"},
    {Name: "@ttsc/broken", Binary: "/cache/broken", ProjectInputs: true},
    {Binary: "/cache/unnamed"},
    {Name: "@ttsc/half", Binary: "/cache/half", ProjectInputs: true},
  }})
  if err != nil {
    t.Fatal(err)
  }
  hint := func(insert string) string {
    return `[{"insert":"` + insert + `","trigger":{"scope":"jsdoc","after":"@tag "}}]`
  }
  answers := map[string]string{
    "good lsp-command-ids":       `["ttsc.fix","ttsc.nothing"]`,
    "good lsp-code-action-kinds": `["source.fixAll.ttsc"]`,
    "good lsp-hints":             hint("one"),
    "good lsp-diagnostics":       fmt.Sprintf(`{"document":[{"code":"document"}],"project":{"uri":%q,"diagnostics":[{"code":"project"}]}}`, projectInputFileURI(config)),
    "good lsp-code-actions": `[{"title":"own","command":{"title":"own","command":"ttsc.fix"}},` +
      `{"title":"foreign","command":{"title":"foreign","command":"ttsc.documents"}},` +
      `{"title":"unknown","command":{"title":"unknown","command":"ttsc.unknown"}},` +
      `{"title":"blank","command":{"title":"blank","command":" "}}]`,
    "good lsp-execute-command ttsc.fix":       `{"changes":{"file:///a.ts":[{"newText":"let"}]}}`,
    "good lsp-execute-command ttsc.nothing":   "null\n",
    "half lsp-command-ids":                    `["ttsc.documents","ttsc.crash"]`,
    "half lsp-hints":                          `[]`,
    "half project-inputs":                     `{"root":"relative"}`,
    "half lsp-diagnostics":                    `[{"code":"legacy"}]`,
    "half lsp-code-actions":                   `[]`,
    "half lsp-execute-command ttsc.documents": `{"documentChanges":[]}`,
  }
  var log bytes.Buffer
  processes := pluginProcesses{
    run: func(command *exec.Cmd) error {
      name := strings.TrimPrefix(command.Args[0], "/cache/")
      key := name + " " + command.Args[1]
      for _, argument := range command.Args {
        if id, ok := strings.CutPrefix(argument, "--command="); ok {
          key += " " + id
        }
      }
      answer, ok := answers[key]
      if name == "unnamed" || key == "half lsp-execute-command ttsc.crash" {
        return errors.New("exit status 9")
      }
      if !ok {
        answer = "{"
      }
      _, err := io.WriteString(command.Stdout, answer)
      return err
    },
    start: func(*exec.Cmd) (*residentProcess, error) { return nil, exec.ErrNotFound },
  }
  requireLog := func(t *testing.T, step string, want ...string) {
    t.Helper()
    lines := strings.Split(strings.TrimSuffix(log.String(), "\n"), "\n")
    log.Reset()
    if len(lines) != len(want) {
      t.Fatalf("%s: logged\n%s\nwant\n%s", step, strings.Join(lines, "\n"), strings.Join(want, "\n"))
    }
    for index, line := range lines {
      if !strings.HasPrefix(line, want[index]) {
        t.Errorf("%s: logged %q, want %q", step, line, want[index])
      }
    }
  }

  synctest.Test(t, func(t *testing.T) {
    source, err := NewNativePluginSource(NativePluginSourceOptions{
      Cwd: root, Tsconfig: config, ManifestJSON: string(manifest), Err: &log, processes: processes,
    })
    if err != nil {
      t.Fatal(err)
    }
    defer source.Close()
    synctest.Wait()
    requireLog(t, "start",
      "ttscserver: @ttsc/broken lsp-command-ids returned invalid JSON: ",
      "ttscserver: /cache/unnamed lsp-command-ids failed: exit status 9",
      "ttscserver: @ttsc/half lsp-code-action-kinds returned invalid JSON: ",
      "ttscserver: @ttsc/broken project-inputs returned invalid JSON: ",
      `ttscserver: @ttsc/half project-inputs returned an invalid snapshot: root "relative" is not an absolute local path`,
      "ttscserver: @ttsc/broken lsp-hints returned invalid JSON: ",
    )
    for range 2 {
      ids, kinds := source.CommandIDs(), source.CodeActionKinds()
      if !reflect.DeepEqual(ids, []string{"ttsc.fix", "ttsc.nothing", "ttsc.documents", "ttsc.crash"}) || !reflect.DeepEqual(kinds, []string{"source.fixAll.ttsc"}) {
        t.Fatalf("the session offers %q and %q", ids, kinds)
      }
      ids[0], kinds[0] = "changed", "changed"
    }

    requireHint := func(step, insert string) {
      t.Helper()
      var want []LSPCompletionHint
      if insert != "" {
        want = []LSPCompletionHint{{Scope: "jsdoc", After: "@tag ", Items: []LSPCompletionItem{{Insert: insert}}}}
      }
      got := source.CompletionHints()
      if !reflect.DeepEqual(got, want) {
        t.Fatalf("%s: hints = %#v, want %#v", step, got, want)
      }
      if len(got) != 0 {
        got[0].Items[0].Insert, got[0].Scope = "changed", "changed"
      }
    }
    notices := 0
    source.SetCompletionHintsObserver(func() { notices++ })
    requireHint("start", "one")
    answers["good lsp-hints"] = hint("two")
    source.RefreshCompletionHints()
    synctest.Wait()
    requireHint("refresh", "two")
    answers["good lsp-hints"] = hint("late")
    source.discoverCompletionHints(1)
    requireHint("superseded answer", "two")
    answers["good lsp-hints"] = `[]`
    source.SetCompletionHintsObserver(nil)
    source.RefreshCompletionHints()
    synctest.Wait()
    requireHint("empty answer", "")
    if notices != 2 {
      t.Errorf("two observed cycles gave %d notices", notices)
    }
    log.Reset()

    findings := source.Diagnostics(LSPDocumentVersion{URI: "file:///a.ts"})
    if len(findings.Document) != 2 || findings.Document[0].Code != "document" || findings.Document[1].Code != "legacy" ||
      findings.Project == nil || findings.Project.URI != projectInputFileURI(config) ||
      len(findings.Project.Diagnostics) != 1 || findings.Project.Diagnostics[0].Code != "project" {
      t.Fatalf("diagnostics = %#v", findings)
    }
    requireLog(t, "diagnostics",
      "ttscserver: @ttsc/broken lsp-diagnostics returned invalid JSON: ",
      "ttscserver: /cache/unnamed lsp-diagnostics failed: exit status 9",
    )
    actions := source.CodeActions("file:///a.ts", LSPRange{}, LSPCodeActionContext{})
    if len(actions) != 1 || actions[0].Title != "own" {
      t.Fatalf("code actions = %#v", actions)
    }
    requireLog(t, "code actions",
      `ttscserver: @ttsc/good returned unowned LSP command "ttsc.documents"`,
      `ttscserver: @ttsc/good returned unowned LSP command "ttsc.unknown"`,
      `ttscserver: @ttsc/good returned unowned LSP command " "`,
      "ttscserver: @ttsc/broken lsp-code-actions returned invalid JSON: ",
      "ttscserver: /cache/unnamed lsp-code-actions failed: exit status 9",
    )
    if findings := source.Diagnostics(LSPDocumentVersion{}); findings.Document != nil || findings.Project != nil {
      t.Errorf("no document has diagnostics %#v", findings)
    }
    if actions := source.CodeActions("", LSPRange{}, LSPCodeActionContext{}); actions != nil {
      t.Errorf("no document has code actions %#v", actions)
    }
    if log.Len() != 0 {
      t.Errorf("a request without a document reached a plugin: %q", log.String())
    }

    if edit, err := source.ExecuteCommand("ttsc.fix", nil); err != nil || edit == nil || len(edit.Changes["file:///a.ts"]) != 1 || edit.Changes["file:///a.ts"][0].NewText != "let" {
      t.Errorf("an edit returned %#v, %v", edit, err)
    }
    if edit, err := source.ExecuteCommand("ttsc.nothing", nil); edit != nil || err != nil {
      t.Errorf("null returned %#v, %v", edit, err)
    }
    for _, row := range []struct {
      command   string
      arguments []json.RawMessage
      want      string
    }{
      {"ttsc.unknown", nil, ErrCommandNotHandled.Error()},
      {"ttsc.fix", []json.RawMessage{json.RawMessage(`{`)}, "ttscserver: encode command arguments: "},
      {"ttsc.crash", nil, "ttscserver: @ttsc/half lsp-execute-command failed: exit status 9"},
      {"ttsc.documents", nil, "ttscserver: @ttsc/half lsp-execute-command returned unsupported WorkspaceEdit.documentChanges"},
    } {
      if edit, err := source.ExecuteCommand(row.command, row.arguments); edit != nil || err == nil || !strings.HasPrefix(err.Error(), row.want) {
        t.Errorf("%s returned %#v, %v; want %q", row.command, edit, err, row.want)
      }
    }
  })

  empty, err := NewNativePluginSource(NativePluginSourceOptions{processes: processes})
  if err != nil {
    t.Fatal(err)
  }
  defer empty.Close()
  if empty.CommandIDs() != nil || empty.CodeActionKinds() != nil || empty.CompletionHints() != nil {
    t.Error("a source without plugins offers something")
  }
  if _, err := empty.run(NativeLSPPluginEntry{}, "lsp-hints"); err == nil || err.Error() != "ttscserver: plugin has no binary" {
    t.Errorf("a plugin without a binary returned %v", err)
  }
}
