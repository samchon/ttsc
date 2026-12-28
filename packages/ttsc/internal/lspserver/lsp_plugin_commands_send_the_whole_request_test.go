package lspserver

import (
  "bytes"
  "encoding/json"
  "errors"
  "io"
  "os"
  "os/exec"
  "reflect"
  "strings"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver/childprocess"
)

// TestPluginCommandsSendTheWholeRequest verifies the one-shot side of the plugin
// protocol: what a command is started with, and what each way of ending means.
//
// The plugin is a separate program, so an argument that is dropped or an answer
// that is misread shows up nowhere else in ttscserver.
//
//  1. Run a read verb and a format of an unsaved buffer against a plugin that
//     has no resident host, and require the complete command of each.
//  2. End the command in every way a process can end and read the result.
//  3. Close the source and require that no further command is started.
//  4. Give the native start a command that cannot start, and require its error
//     and the bound of the wait for its streams.
//
// @evidence contracts/testing.md#behavioral-verification The real source builds the command and reads its writers; only the start of the process is supplied, through the source's own field.
// @evidence contracts/testing.md#independent-expectations Arguments, directory, input bytes and messages are literals of the plugin protocol.
// @evidence contracts/testing.md#distinguishing-cases Success, a failure with and without stderr, output on a failure, an oversized answer, a signal, a missing program and a closed session give different results.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; it starts no process.
func TestPluginCommandsSendTheWholeRequest(t *testing.T) {
  type call struct {
    args  []string
    input string
  }
  var calls []call
  var stdout, stderr string
  var failure error
  source := &NativePluginSource{
    cwd:                "/project root",
    tsconfig:           "/project root/tsconfig.json",
    pluginsJSON:        `[{"transform":"lint"}]`,
    projectContextJSON: `{"physicalProjectRoot":"/project root"}`,
    err:                &bytes.Buffer{},
    owners:             map[string]NativeLSPPluginEntry{},
  }
  source.processes = pluginProcesses{
    run: func(command *exec.Cmd) error {
      if command.Dir != "/project root" || !reflect.DeepEqual(command.Env, os.Environ()) || command.Cancel == nil {
        t.Errorf("command environment changed: dir=%q cancellable=%v", command.Dir, command.Cancel != nil)
      }
      sent := call{args: command.Args}
      if command.Stdin != nil {
        input, err := io.ReadAll(command.Stdin)
        if err != nil {
          t.Error(err)
        }
        sent.input = string(input)
      }
      calls = append(calls, sent)
      _, _ = io.WriteString(command.Stdout, stdout)
      _, _ = io.WriteString(command.Stderr, stderr)
      return failure
    },
    start: func(*exec.Cmd) (*residentProcess, error) { return nil, errors.New("no resident host") },
  }
  plugin := NativeLSPPluginEntry{Name: "@ttsc/lint", Binary: "/cache/plugin", ProjectContextArgs: true}
  source.owners["ttsc.format"] = plugin
  base := []string{"--cwd=/project root", "--tsconfig=/project root/tsconfig.json", `--plugins-json=[{"transform":"lint"}]`, `--project-context-json={"physicalProjectRoot":"/project root"}`}
  command := func(verb string, args ...string) []string {
    return append(append([]string{"/cache/plugin", verb}, base...), args...)
  }

  stdout = " [] \n"
  if body, err := source.run(plugin, serveVerbDiagnostics, "--uri=file:///a.ts"); err != nil || string(body) != "[]" {
    t.Fatalf("diagnostics = %q, %v", body, err)
  }
  stdout = `{"changes":{"file:///a.ts":[{"newText":"let"}]}}`
  edit, err := source.ExecuteCommandWithContent("ttsc.format", []json.RawMessage{json.RawMessage(`"file:///a.ts"`)}, "var a;\r\n", true)
  if err != nil || edit == nil || edit.Changes["file:///a.ts"][0].NewText != "let" {
    t.Fatalf("format = %#v, %v", edit, err)
  }
  if _, err := source.ExecuteCommandWithContent("ttsc.format", nil, "", false); err != nil {
    t.Fatal(err)
  }
  want := []call{
    {args: command("lsp-diagnostics", "--uri=file:///a.ts")},
    {args: command("lsp-execute-command", "--command=ttsc.format", `--arguments-json=["file:///a.ts"]`, "--content-stdin"), input: "var a;\r\n"},
    {args: command("lsp-execute-command", "--command=ttsc.format", "--arguments-json=null")},
  }
  if !reflect.DeepEqual(calls, want) {
    t.Fatalf("commands:\n%q\nwant:\n%q", calls, want)
  }

  for _, end := range []struct {
    name, stdout, stderr string
    failure              error
    want                 string
  }{
    {"exit status with a reason", "[]", " rule crashed\n", errors.New("exit status 2"), "ttscserver: @ttsc/lint lsp-command-ids failed: rule crashed"},
    {"exit status alone", "[]", "", errors.New("exit status 2"), "ttscserver: @ttsc/lint lsp-command-ids failed: exit status 2"},
    {"signal", "[", "", errors.New("signal: killed"), "ttscserver: @ttsc/lint lsp-command-ids failed: signal: killed"},
    {"missing program", "", "", exec.ErrNotFound, "ttscserver: @ttsc/lint lsp-command-ids failed: executable file not found"},
    {"oversized answer", strings.Repeat("x", nativePluginCommandStdoutLimit+1), "", nil, "ttscserver: @ttsc/lint lsp-command-ids produced more than 4194304 bytes on stdout"},
  } {
    t.Run(end.name, func(t *testing.T) {
      stdout, stderr, failure = end.stdout, end.stderr, end.failure
      if body, err := source.run(plugin, "lsp-command-ids"); body != nil || err == nil || !strings.HasPrefix(err.Error(), end.want) {
        t.Fatalf("result = %d bytes, %v; want %s", len(body), err, end.want)
      }
    })
  }

  sent := len(calls)
  if _, err := source.run(NativeLSPPluginEntry{Name: "@ttsc/lint", Binary: " "}, "lsp-command-ids"); err == nil || err.Error() != "ttscserver: @ttsc/lint has no binary" {
    t.Fatalf("an entry without a binary returned %v", err)
  }
  if err := source.Close(); err != nil {
    t.Fatal(err)
  }
  if _, err := source.run(plugin, "lsp-command-ids"); err == nil {
    t.Fatal("a closed session answered")
  }
  if len(calls) != sent {
    t.Fatal("a command was started without a binary or after the session closed")
  }

  // The error of the command keeps os/exec from starting anything. A process
  // that a rule left behind can hold the streams of a real one open.
  absent := errors.New("no such program")
  unstarted := &exec.Cmd{Path: "absent", Err: absent, Stdout: &childprocess.Buffer{}, Stderr: &childprocess.Buffer{}}
  if err := (&NativePluginSource{}).operations().run(unstarted); err != absent {
    t.Errorf("a program that cannot start returned %v", err)
  }
  if unstarted.WaitDelay != time.Second {
    t.Errorf("a plugin command that has ended is waited for %v, want one second", unstarted.WaitDelay)
  }
}
