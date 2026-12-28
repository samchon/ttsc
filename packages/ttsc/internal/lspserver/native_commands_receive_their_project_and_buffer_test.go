package lspserver

import (
  "encoding/json"
  "io"
  "slices"
  "strings"
  "testing"
)

// TestNativeCommandsReceiveTheirProjectAndBuffer verifies the arguments and the
// input of a sidecar.
//
// An editor may open a project through a link, and its paths then differ from
// those that the launcher resolved. The sidecar has to work in the physical
// folder and still learn the editor's names. A buffer that the user emptied is an
// open document, and formatting the file on disk in its place would bring the
// deleted text back.
//
//  1. Encode a command for an open, an emptied and a closed document.
//  2. Take the physical project from the context, and fall back to the editor's
//     where the context names none.
//  3. Build the arguments of each verb with and without the context.
//
// @evidence contracts/testing.md#behavioral-verification nativeExecuteCommandInput, nativeSidecarContext and nativePluginCommandArgs answer, and every argument, the whole input and the folders are compared.
// @evidence contracts/testing.md#independent-expectations The argument lists are written out, with a space in the folder so that a joined or quoted argument is seen.
// @evidence contracts/testing.md#distinguishing-cases An emptied buffer differs from a closed document in its presence alone. The context is sent only to a plugin that takes it, and only if it is not blank.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over text. No path is opened and no sidecar starts.
func TestNativeCommandsReceiveTheirProjectAndBuffer(t *testing.T) {
  uri := []json.RawMessage{json.RawMessage(`"file:///tmp/a.ts"`)}
  format := []string{"--command=ttsc.format.document", `--arguments-json=["file:///tmp/a.ts"]`}
  for _, row := range []struct {
    name, text string
    open       bool
    want       []string
  }{
    {"an open document", "const buffered = 1;", true, append(slices.Clone(format), "--content-stdin")},
    {"an emptied document", "", true, append(slices.Clone(format), "--content-stdin")},
    {"a closed document", "", false, format},
  } {
    args, stdin, err := nativeExecuteCommandInput("ttsc.format.document", uri, row.text, row.open)
    if err != nil || !slices.Equal(args, row.want) || (stdin != nil) != row.open {
      t.Errorf("%s: %v with an input %t, %v, want %v", row.name, args, stdin != nil, err, row.want)
      continue
    }
    if stdin == nil {
      continue
    }
    if text, err := io.ReadAll(stdin); err != nil || string(text) != row.text {
      t.Errorf("%s: the input is %q, %v", row.name, text, err)
    }
  }
  if args, _, err := nativeExecuteCommandInput("ttsc.format.document", []json.RawMessage{json.RawMessage(`{`)}, "", false); err == nil || !strings.HasPrefix(err.Error(), "ttscserver: encode command arguments: ") {
    t.Errorf("cut arguments gave %v, %v", args, err)
  }

  const context = `{"invocationCwd":"/logical","logicalConfigPath":"/logical/tsconfig.json","physicalConfigPath":"/physical root/physical.json","physicalProjectRoot":"/physical root"}`
  for _, row := range []struct{ context, cwd, config string }{
    {context, "/physical root", "/physical root/physical.json"},
    {`{"physicalProjectRoot":"/physical root"}`, "/physical root", "tsconfig.json"},
    {`{"physicalConfigPath":"/physical root/physical.json"}`, "/client", "/physical root/physical.json"},
    {`{"physicalProjectRoot":" \t","physicalConfigPath":""}`, "/client", "tsconfig.json"},
    {`null`, "/client", "tsconfig.json"},
    {``, "/client", "tsconfig.json"},
  } {
    if cwd, config, err := nativeSidecarContext("/client", "tsconfig.json", json.RawMessage(row.context)); err != nil || cwd != row.cwd || config != row.config {
      t.Errorf("%s: %q, %q, %v, want %q, %q", row.context, cwd, config, err, row.cwd, row.config)
    }
  }
  if _, _, err := nativeSidecarContext("/client", "tsconfig.json", json.RawMessage(`{"physicalProjectRoot":1}`)); err == nil || !strings.HasPrefix(err.Error(), "ttscserver: decode project context: ") {
    t.Errorf("a context of a wrong type gave %v", err)
  }

  const plugins = `[{"config":{"mode":"strict"},"name":"@ttsc/fake","stage":"check"}]`
  for _, command := range []string{"lsp-command-ids", "lsp-code-action-kinds", "lsp-diagnostics", "lsp-code-actions", "lsp-execute-command"} {
    project := []string{command, "--cwd=/physical root", "--tsconfig=/physical root/physical.json", "--plugins-json=" + plugins}
    for _, row := range []struct {
      name    string
      takes   bool
      context string
      want    []string
    }{
      {"a plugin that takes the context", true, context, append(slices.Clone(project), "--project-context-json="+context, "--uri=file:///tmp/a.ts")},
      {"a plugin that does not", false, context, append(slices.Clone(project), "--uri=file:///tmp/a.ts")},
      {"a blank context", true, " \n", append(slices.Clone(project), "--uri=file:///tmp/a.ts")},
    } {
      extra := []string{"--uri=file:///tmp/a.ts"}
      got := nativePluginCommandArgs(NativeLSPPluginEntry{ProjectContextArgs: row.takes}, command, "/physical root", "/physical root/physical.json", plugins, row.context, extra)
      if !slices.Equal(got, row.want) {
        t.Errorf("%s, %s: %v, want %v", command, row.name, got, row.want)
      }
    }
  }
}
