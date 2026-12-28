package linthost

import (
  "bytes"
  "encoding/json"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestResidentHostsRefuseWhatTheyCannotLoad verifies that both resident hosts
// say why a project has no Program, and serve it once it has one.
//
// Neither host ends with a request that fails. It keeps no trace of the failed
// load, so the user who repairs the cause needs no restart.
//
//  1. Start each host with flags it cannot use.
//  2. Ask the editor host for its lists and report a change without a file.
//  3. Send compiler arguments that are no list, and an option that the compiler
//     does not have. Then remove them, and require the finding of the document.
//  4. Give both hosts a private config path that is not absolute, and the check
//     host one that is missing, one the compiler refuses, and the tsconfig itself.
//  5. Have the check host invalidate a project before its first load, check
//     another one while the first has no Program, and take a change without a
//     name. Require each count of loads.
//  6. Check with the diagnostics flag.
//
// @evidence contracts/testing.md#behavioral-verification The loops and the request handlers of both hosts answer authored requests, and their codes, messages and load counts are read.
// @evidence contracts/testing.md#independent-expectations Each refusal names what the test broke. The authored var declaration gives the finding of a project that loads.
// @evidence contracts/testing.md#distinguishing-cases A host that cannot start differs from a request that fails. Every refusal is followed by a request that the same host serves.
// @evidence contracts/testing.md#execution-ownership The hosts run in this Go process on temporary projects. The test sets the variables of its process while it runs alone.
func TestResidentHostsRefuseWhatTheyCannotLoad(t *testing.T) {
  runAlone(t)
  t.Setenv(pluginConfigDirEnv, "")
  root := writeIncludedProject(t, map[string]string{"main.ts": "var a = 1;\nexport { a };\n"})
  seedLintRules(t, root, map[string]string{"no-var": "error"})
  document := lintTestFileURI(t, filepath.Join(root, "src", "main.ts"))
  argv := func(directory string, extra ...string) []string {
    return append([]string{"--cwd", directory, "--plugins-json", lintManifest(t)}, extra...)
  }

  for name, exported := range map[string]func(io.Reader, io.Writer, []string) int{
    "check-serve": RunCheckServe,
    "lsp-serve":   RunLSPServe,
  } {
    var out bytes.Buffer
    if code := exported(strings.NewReader("{}\n"), &out, argv(root, "--project-context-json={")); code != 2 || out.Len() != 0 {
      t.Errorf("%s with a broken context ends with %d and %q", name, code, out.String())
    }
  }

  editor := residentEditor(t, root)
  if reply := sendEditorRequest(t, editor, serveLSPRequest{Verb: "lsp-code-action-kinds"}); reply.Code != 0 || !strings.Contains(string(reply.Result), `"quickfix.ttsc"`) {
    t.Errorf("the kinds of the editor host: %+v", reply)
  }
  // finds asks for the document and requires its finding, or none.
  finds := func(step string, findings int, changed ...string) *program {
    t.Helper()
    reply := sendEditorRequest(t, editor, serveLSPRequest{Verb: "lsp-diagnostics", URI: document, Changed: changed})
    var result lspDiagnosticsResult
    if err := json.Unmarshal(reply.Result, &result); err != nil || reply.Code != 0 || len(result.Document) != findings {
      t.Errorf("%s: code %d, error %q and %s, want %d findings", step, reply.Code, reply.Error, reply.Result, findings)
    }
    return editor.resident.programs.entries[residentProgramKey(editor)]
  }
  refuses := func(step, want string) {
    t.Helper()
    reply := sendEditorRequest(t, editor, serveLSPRequest{Verb: "lsp-diagnostics", URI: document})
    if reply.Code != 2 || !strings.Contains(reply.Error, want) {
      t.Errorf("%s: code %d with %q, want 2 with %q", step, reply.Code, reply.Error, want)
    }
  }
  first := finds("a project that loads", 1)
  if finds("a change without a file", 1, "http://localhost/main.ts") != first {
    t.Error("a change without a file replaced the Program")
  }
  t.Setenv(tsgoArgsEnv, "{")
  refuses("arguments that are no list", "@ttsc/lint: invalid "+tsgoArgsEnv+": ")
  t.Setenv(tsgoArgsEnv, `["--nowhere"]`)
  finds("an option the compiler does not have", 0)
  t.Setenv(tsgoArgsEnv, "")
  finds("repaired arguments", 1)
  const relative = "linthost: semantic config path must be absolute: private.json"
  editor.resident.programs.invalidate()
  editor.semanticConfigPath = "private.json"
  refuses("a relative private config", "@ttsc/lint: "+relative)
  editor.semanticConfigPath = ""
  finds("a repaired private config", 1)

  broken := filepath.Join(t.TempDir(), "broken.json")
  writeFile(t, broken, `{"compilerOptions":{"target":"nowhere"}}`)
  other := writeIncludedProject(t, map[string]string{"main.ts": "export const a = 1;\n"})
  seedLintRules(t, other, map[string]string{"no-var": "error"})
  t.Chdir(root)
  base, err := parseFixtureFlags("check-serve", argv(root, "--diagnostics"), nil, nil)
  if err != nil {
    t.Fatal(err)
  }
  base.noEmit = true
  projects := newCheckServeProjects(base, root)
  defer projects.close()
  for _, step := range []struct {
    name    string
    config  string
    args    []string
    request serveCheckRequest
    status  int
    loads   int
    reused  bool
    want    string
  }{
    {name: "a relative private config", config: "private.json", request: serveCheckRequest{Invalidate: true}, status: 2, want: "@ttsc/lint: " + relative},
    {name: "another project", request: serveCheckRequest{Project: argv(other)}, loads: 1},
    {name: "a missing private config", config: filepath.Join(root, "gone.json"), status: 2, want: "gone.json"},
    {name: "a private config the compiler refuses", config: broken, status: 2, want: "broken.json"},
    {name: "an option the compiler does not have", args: []string{"--nowhere"}, status: 2, want: "'--nowhere'"},
    {name: "the tsconfig as its own private config", config: filepath.Join(root, "tsconfig.json"), status: 2, loads: 1, want: "[no-var]"},
    {name: "an unchanged project", request: serveCheckRequest{Complete: true}, status: 2, loads: 1, reused: true, want: "[no-var]"},
    {name: "a change without a name", request: serveCheckRequest{Changed: []string{" "}}, status: 2, loads: 2, want: "[no-var]"},
  } {
    base.semanticConfigPath, base.tsgoArgs = step.config, step.args
    line, err := json.Marshal(step.request)
    if err != nil {
      t.Fatal(err)
    }
    var out bytes.Buffer
    if err := projects.handle(string(line), json.NewEncoder(&out)); err != nil {
      t.Fatal(err)
    }
    var reply serveCheckResponse
    if err := json.Unmarshal(out.Bytes(), &reply); err != nil {
      t.Fatal(err)
    }
    if reply.Status != step.status || reply.Telemetry.ProgramLoads != step.loads || reply.Telemetry.Reused != step.reused || !strings.Contains(reply.Stderr, step.want) {
      t.Errorf("%s: %+v, want status %d after %d loads, reused %t, with %q", step.name, reply, step.status, step.loads, step.reused, step.want)
    }
    // The base project alone has the flag, and a failed load ends before it.
    loaded := len(step.request.Project) == 0 && step.loads != 0
    summary := fmt.Sprintf("@ttsc/lint resident check: pid=%d programLoads=%d programUpdates=0 reused=%t checkedFiles=", os.Getpid(), step.loads, step.reused)
    if strings.Contains(reply.Stdout, summary) != loaded {
      t.Errorf("%s: the diagnostics flag printed %q", step.name, reply.Stdout)
    }
  }
}
