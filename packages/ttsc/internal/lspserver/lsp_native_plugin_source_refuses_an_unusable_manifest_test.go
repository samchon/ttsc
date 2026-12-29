package lspserver

import (
  "encoding/json"
  "os"
  "path/filepath"
  "reflect"
  "strings"
  "testing"
  "testing/synctest"
)

// TestNativePluginSourceRefusesAnUnusableManifest verifies which launcher
// manifests end the start of a session.
//
// The launcher fingerprints the inputs before the server starts. A session that
// started over inputs that changed in between would keep an outdated plugin, and
// one that ended without closing its plugin process would leave that behind.
//
//  1. Give each unusable manifest and require its error. Require that every
//     plugin process that started also ended.
//  2. Give startup inputs under a shared key, and require the session to hold
//     them without asking the plugin.
//
// @evidence contracts/testing.md#behavioral-verification Construction returns the error of each manifest and retires its process, while the valid manifest yields the declared inputs.
// @evidence contracts/testing.md#independent-expectations The errors are authored text, and the declared file is a path that the test chose.
// @evidence contracts/testing.md#distinguishing-cases Each row changes one member of a usable manifest: its JSON, context, key, root, fingerprint or selection. Requests of the valid session show that it did not ask for the inputs.
// @evidence contracts/testing.md#execution-ownership The unit constructs the real source over the authored resident host of this package and temporary files. No launcher or plugin process runs.
func TestNativePluginSourceRefusesAnUnusableManifest(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  file := filepath.Join(root, "ttsc.config.json")
  if err := os.WriteFile(file, []byte("{}"), 0o644); err != nil {
    t.Fatal(err)
  }
  stale := strings.Repeat("0", 64)
  manifest := func(change func(*NativePluginManifest)) string {
    t.Helper()
    value := NativePluginManifest{
      LSPPlugins:           []NativeLSPPluginEntry{{Name: "@ttsc/lint", Binary: "/cache/plugin", ProjectInputs: true, InitialProjectInputKey: "shared"}},
      InitialProjectInputs: map[string]LSPProjectInputSnapshot{"shared": {Root: root, Files: []string{file}, ReloadFiles: []string{file}}},
    }
    if change != nil {
      change(&value)
    }
    encoded, err := json.Marshal(value)
    if err != nil {
      t.Fatal(err)
    }
    return string(encoded)
  }
  synctest.Test(t, func(t *testing.T) {
    construct := func(text string) (*authoredResidents, *NativePluginSource, error) {
      hosts, _ := newAuthoredResidents(t)
      hosts.answer = func(string) (string, bool) { return `{"result":[],"code":0}` + "\n", false }
      source, err := NewNativePluginSource(NativePluginSourceOptions{Cwd: root, ManifestJSON: text, Err: &hosts.log, processes: hosts.processes()})
      return hosts, source, err
    }
    for _, row := range []struct {
      name, manifest, want string
      started              int
    }{
      {"broken JSON", `{`, "ttscserver: invalid LSP plugin manifest: ", 0},
      {"a context that is no object", manifest(func(value *NativePluginManifest) { value.ProjectContext = json.RawMessage(`[1]`) }), "ttscserver: decode project context: ", 0},
      {"a missing key", manifest(func(value *NativePluginManifest) { value.InitialProjectInputs = nil }), `ttscserver: @ttsc/lint initial project inputs key "shared" is missing from the manifest`, 1},
      {"another root", manifest(func(value *NativePluginManifest) {
        value.InitialProjectInputs["shared"] = LSPProjectInputSnapshot{Root: filepath.Dir(root)}
      }), "ttscserver: @ttsc/lint initial project inputs are invalid: ", 1},
      {"a changed input", manifest(func(value *NativePluginManifest) {
        value.InitialProjectInputs["shared"] = LSPProjectInputSnapshot{Root: root, ReloadFiles: []string{file}, ReloadFileDigests: map[string]string{file: stale}}
      }), "ttscserver: @ttsc/lint project selection inputs changed during startup", 1},
      {"an unusable selection", manifest(func(value *NativePluginManifest) {
        value.SelectionInputs = &NativePluginSelectionInputs{DescriptorFiles: map[string]map[string]string{"relative": {}}}
      }), "ttscserver: plugin selection inputs are invalid: ", 1},
      {"a changed selection", manifest(func(value *NativePluginManifest) {
        value.SelectionInputs = &NativePluginSelectionInputs{DescriptorFiles: map[string]map[string]string{root: {filepath.Base(file): stale}}}
      }), "ttscserver: plugin selection inputs changed during startup", 1},
    } {
      hosts, source, err := construct(row.manifest)
      if source != nil || err == nil || !strings.HasPrefix(err.Error(), row.want) {
        t.Errorf("%s: %v, want %q", row.name, err, row.want)
      }
      if len(hosts.starts) != row.started || hosts.retired != row.started {
        t.Errorf("%s: %d plugin processes started and %d ended", row.name, len(hosts.starts), hosts.retired)
      }
    }

    hosts, source, err := construct(manifest(nil))
    if err != nil {
      t.Fatal(err)
    }
    defer source.Close()
    synctest.Wait()
    want := []string{`{"verb":"lsp-command-ids"}`, `{"verb":"lsp-code-action-kinds"}`, `{"verb":"lsp-hints"}`}
    if !reflect.DeepEqual(hosts.requests, want) {
      t.Errorf("the session asked %q, want %q", hosts.requests, want)
    }
    if files := source.ProjectInputs().Files; len(files) != 1 || filepath.Base(files[0]) != filepath.Base(file) {
      t.Errorf("the session holds %q, want %s", files, file)
    }
  })
}
