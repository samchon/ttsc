package lspserver

import (
  "bytes"
  "fmt"
  "io"
  "os"
  "os/exec"
  "path/filepath"
  "slices"
  "testing"
)

// TestProjectDiagnosticsJudgeEveryAnswer verifies what each answer of a plugin
// does to the findings the editor shows for the whole project.
//
// An unusable answer that counts as complete lets the proxy withdraw findings
// that still hold. An older one that is stored brings back what was fixed, and
// one for another configuration file would be shown on this one.
//
//  1. Let a plugin answer with findings, in three unusable ways and with none.
//     Only a usable answer is complete, names its producer and changes the
//     published findings.
//  2. Store the answer of the refresh before the last one: nothing changes.
//  3. Store another plugin's answer for a foreign configuration: it is logged
//     and left out.
//  4. Change a published copy: the retained findings stay as they were.
//
// @evidence contracts/testing.md#behavioral-verification The real refresh decodes and stores the answers, and its result and publication are compared.
// @evidence contracts/testing.md#independent-expectations Verdicts, codes and the client's spelling of the configuration are authored beside each answer.
// @evidence contracts/testing.md#distinguishing-cases A wrong shape, null, a missing URI and an empty list each look like no findings, but only the last one clears them.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; the plugin process is the source's own supplied value and no process starts.
func TestProjectDiagnosticsJudgeEveryAnswer(t *testing.T) {
  root := t.TempDir()
  if err := os.Mkdir(filepath.Join(root, "src"), 0o755); err != nil {
    t.Fatal(err)
  }
  config := filepath.Join(root, "tsconfig.json")
  if err := os.WriteFile(config, []byte("{}"), 0o644); err != nil {
    t.Fatal(err)
  }
  separator := string(os.PathSeparator)
  // The plugin names the same file by another spelling than the client.
  answered := projectInputFileURI(root + separator + "src" + separator + ".." + separator + "tsconfig.json")
  found := func(uri string, code string) string {
    return fmt.Sprintf(`{"uri":%q,"diagnostics":[{"code":%q,"message":"found"}]}`, uri, code)
  }

  var log bytes.Buffer
  var answer string
  plugin := NativeLSPPluginEntry{Name: "@ttsc/lint", Binary: "/cache/plugin", ProjectDiagnostics: true}
  foreign := NativeLSPPluginEntry{Name: "@ttsc/foreign", Binary: "/cache/foreign"}
  source := &NativePluginSource{
    clientTsconfig: config,
    err:            &log,
    plugins:        []NativeLSPPluginEntry{plugin, foreign},
    processes: pluginProcesses{
      run: func(command *exec.Cmd) error {
        _, err := io.WriteString(command.Stdout, answer)
        return err
      },
      start: func(*exec.Cmd) (*residentProcess, error) { return nil, exec.ErrNotFound },
    },
  }
  published := func(step string, publication *LSPProjectDiagnostics, want ...string) {
    t.Helper()
    if publication == nil || publication.URI != projectInputFileURI(config) {
      t.Fatalf("%s: published %#v, want the client's %s", step, publication, config)
    }
    var codes []string
    for _, diagnostic := range publication.Diagnostics {
      codes = append(codes, fmt.Sprint(diagnostic.Code))
    }
    if !slices.Equal(codes, want) {
      t.Fatalf("%s: published %q, want %q", step, codes, want)
    }
  }

  for _, step := range []struct {
    name, answer string
    usable       bool
    want         []string
  }{
    {"findings", found(answered, "first"), true, []string{"first"}},
    {"a wrong shape", `{"uri":7}`, false, []string{"first"}},
    {"null", `null`, false, []string{"first"}},
    {"no configuration", `{"uri":"","diagnostics":[]}`, false, []string{"first"}},
    {"none", fmt.Sprintf(`{"uri":%q,"diagnostics":[]}`, answered), true, nil},
    {"other findings", found(answered, "second"), true, []string{"second"}},
  } {
    answer = step.answer
    result := source.ProjectDiagnosticsForOwners(nil)
    if _, refreshed := result.refreshed[pluginKey(plugin)]; result.selected != 1 || result.complete != step.usable || refreshed != step.usable {
      t.Fatalf("%s: selected %d, complete %t, refreshed %t; want 1 and %t", step.name, result.selected, result.complete, refreshed, step.usable)
    }
    published(step.name, result.publication, step.want...)
  }

  store := func(entry NativeLSPPluginEntry, generation uint64, uri string) {
    source.storeProjectDiagnostics(entry, generation, &LSPProjectDiagnostics{URI: uri, Diagnostics: []LSPDiagnostic{{Code: "stored"}}})
  }
  store(plugin, source.projectDiagnosticsSequence.Load()-1, answered)
  published("an older answer", source.projectDiagnosticsSnapshot(), "second")

  log.Reset()
  store(foreign, 1, projectInputFileURI(filepath.Join(root, "src", "tsconfig.json")))
  published("a foreign configuration", source.projectDiagnosticsSnapshot(), "second")
  if !bytes.Contains(log.Bytes(), []byte(foreign.Name)) {
    t.Errorf("the plugin that was left out is not named in %q", log.String())
  }

  if uri := source.clientProjectURI("untitled:tsconfig"); uri != "untitled:tsconfig" {
    t.Errorf("a URI without a file became %s", uri)
  }

  source.projectDiagnosticsSnapshot().Diagnostics[0].Code = "changed"
  published("a changed copy", source.projectDiagnosticsSnapshot(), "second")
}
