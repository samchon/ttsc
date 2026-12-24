package linthost

import (
  "encoding/json"
  "strings"
  "testing"
  "unicode/utf16"
)

func executeLSPCommandEditForTest(t *testing.T, root string, uri string, command string) *lspWorkspaceEdit {
  t.Helper()
  return executeLSPCommandEditWithManifestForTest(t, root, uri, command, lintManifest(t))
}

func executeLSPCommandEditWithManifestForTest(t *testing.T, root string, uri string, command string, pluginsJSON string) *lspWorkspaceEdit {
  t.Helper()
  uriArg, err := json.Marshal(uri)
  if err != nil {
    t.Fatal(err)
  }
  return executeLSPCommandEditWithArgumentsForTest(
    t,
    root,
    command,
    []json.RawMessage{uriArg},
    pluginsJSON,
  )
}

func executeLSPCommandEditWithArgumentsForTest(
  t *testing.T,
  root string,
  command string,
  arguments []json.RawMessage,
  pluginsJSON string,
) *lspWorkspaceEdit {
  t.Helper()
  argsJSON, err := json.Marshal(arguments)
  if err != nil {
    t.Fatal(err)
  }
  code, stdout, stderr := runCommand(t, []string{
    "lsp-execute-command",
    "--cwd", root,
    "--plugins-json", pluginsJSON,
    "--command", command,
    "--arguments-json", string(argsJSON),
  })
  if code != 0 || stderr != "" {
    t.Fatalf("lsp-execute-command mismatch: code=%d stdout=%q stderr=%q", code, stdout, stderr)
  }
  if strings.TrimSpace(stdout) == "null" {
    return nil
  }
  var edit lspWorkspaceEdit
  if err := json.Unmarshal([]byte(stdout), &edit); err != nil {
    t.Fatalf("lsp-execute-command JSON: %v\n%s", err, stdout)
  }
  return &edit
}

func executeLSPCommandAppliedTextForTest(t *testing.T, root string, uri string, command string, source string) string {
  t.Helper()
  return executeLSPCommandAppliedTextWithManifestForTest(t, root, uri, command, source, lintManifest(t))
}

func executeLSPCommandAppliedTextWithManifestForTest(t *testing.T, root string, uri string, command string, source string, pluginsJSON string) string {
  t.Helper()
  edit := executeLSPCommandEditWithManifestForTest(t, root, uri, command, pluginsJSON)
  if edit == nil || len(edit.Changes) != 1 || len(edit.Changes[uri]) == 0 {
    t.Fatalf("lsp-execute-command %s returned no unique edit for %q: %#v", command, uri, edit)
  }
  return applyLSPWorkspaceEditForTest(t, source, edit.Changes[uri])
}

// useLSPCommandCopyForTest makes the commands of a test run on the temporary
// copy of its project and returns the name of the rule that its config must
// enable for that. The rule declares no cache scope; built-in rules do, so a
// command with only those runs on an overlay and proves nothing about the copy.
//
// A test calls it before its first command, or from a subtest, because the
// registered rule keeps it from running beside others. A test whose commands
// copied no file fails.
func useLSPCommandCopyForTest(t *testing.T) string {
  t.Helper()
  runAlone(t)
  const unscoped = "lsp-command/unscoped"
  installProjectResultFileRuleTestDouble(t, projectResultFileRuleTestDouble{name: unscoped})
  work, previous := &lspCommandWork{}, commandWork
  commandWork = work
  t.Cleanup(func() {
    commandWork = previous
    if !t.Failed() && !t.Skipped() && work.Copied == 0 {
      t.Error("no command of this test copied the project")
    }
  })
  return unscoped
}

// assertLSPFixAllOnBothPathsForTest requires the same no-var rewrite of a
// document from the overlay and from the temporary copy of its project. It
// writes the config of the project itself and must hold the first command of the
// test.
func assertLSPFixAllOnBothPathsForTest(t *testing.T, root string, uri string, source string, want string) {
  t.Helper()
  unscoped := useLSPCommandCopyForTest(t)
  for _, path := range []struct {
    name  string
    rules map[string]string
  }{
    {name: "overlay", rules: map[string]string{"no-var": "error"}},
    {name: "copy", rules: map[string]string{"no-var": "error", unscoped: "error"}},
  } {
    seedLintRules(t, root, path.rules)
    if got := executeLSPCommandAppliedTextForTest(t, root, uri, commandLintFixAll, source); got != want {
      t.Fatalf("LSP fix text on the %s:\nwant %q\ngot  %q", path.name, want, got)
    }
  }
}

func applyLSPWorkspaceEditForTest(t *testing.T, source string, edits []lspTextEdit) string {
  t.Helper()
  next := source
  for i := len(edits) - 1; i >= 0; i-- {
    edit := edits[i]
    start := byteOffsetForLSPPositionForTest(t, next, edit.Range.Start)
    end := byteOffsetForLSPPositionForTest(t, next, edit.Range.End)
    next = next[:start] + edit.NewText + next[end:]
  }
  return next
}

func byteOffsetForLSPPositionForTest(t *testing.T, source string, position lspPosition) int {
  t.Helper()
  line, character := 0, 0
  for offset, r := range source {
    if line == position.Line && character == position.Character {
      return offset
    }
    if r == '\n' {
      line++
      character = 0
      continue
    }
    width := utf16.RuneLen(r)
    if width < 1 {
      width = 1
    }
    character += width
  }
  if line == position.Line && character == position.Character {
    return len(source)
  }
  t.Fatalf("position %#v outside source %q", position, source)
  return 0
}
