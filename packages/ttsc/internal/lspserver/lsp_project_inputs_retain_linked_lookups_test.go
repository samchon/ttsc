package lspserver

import (
  "errors"
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "syscall"
  "testing"
)

// TestLSPProjectInputsRetainLinkedLookups follows one external directory
// link from the contributor's declarations to editor registration and event
// routing. Replacing the link changes no target bytes (#3465).
//
//  1. Publish a missing file, an unmatched glob and selection inputs under
//     both their declared names and the names of their current targets.
//  2. Check the editor watches the link itself as well as both populations.
//  3. Redirect the link to an identical tree and check the owning producer
//     and the selection baseline before publishing the new targets.
//
// @evidence contracts/testing.md#behavioral-verification A real directory link changes between two native trees. The normalized publication drives watcher patterns, producer membership and reload decisions.
// @evidence contracts/testing.md#independent-expectations Each expected base, relative pattern and owner comes from the authored layout. Both configuration files have the same bytes and the missing paths never exist.
// @evidence contracts/testing.md#distinguishing-cases A data link refreshes one producer, a selection link requires restart and unrelated entries in a narrowed directory have no effect. After rediscovery only the new target contributes.
// @evidence contracts/testing.md#execution-ownership This Go unit owns the temporary trees and calls the host directly. Only a Windows denial of symlink privilege skips the fixture. No editor or sidecar starts.
func TestLSPProjectInputsRetainLinkedLookups(t *testing.T) {
  directory := func() string {
    t.Helper()
    name, err := filepath.EvalSymlinks(t.TempDir())
    if err != nil {
      t.Fatal(err)
    }
    return name
  }
  root, parent := directory(), directory()
  first, second := directory(), directory()
  for _, target := range []string{first, second} {
    if err := os.Mkdir(filepath.Join(target, "settings"), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(filepath.Join(target, "config.ts"), []byte("export {}"), 0o600); err != nil {
      t.Fatal(err)
    }
  }
  alias := filepath.Join(parent, "current")
  point := func(target string) {
    t.Helper()
    if err := os.Symlink(target, alias); err != nil {
      if runtime.GOOS == "windows" && errors.Is(err, syscall.Errno(1314)) {
        t.Skipf("Windows symlink privilege is unavailable: %v", err)
      }
      t.Fatal(err)
    }
  }
  point(first)
  plugin := NativeLSPPluginEntry{Binary: "linked-input", ProjectInputs: true, ProjectDiagnostics: true}
  publish := func(target string, selection bool) *NativePluginSource {
    t.Helper()
    inputs := LSPProjectInputSnapshot{Root: root, ReloadDirectoryEntries: map[string][]string{}}
    for _, base := range []string{alias, target, target} {
      if selection {
        location := filepath.Join(base, "settings")
        inputs.ReloadFiles = append(inputs.ReloadFiles, filepath.Join(base, "config.ts"))
        inputs.ReloadDirectories = append(inputs.ReloadDirectories, location)
        inputs.ReloadDirectoryEntries[location] = []string{"chosen.ts"}
      } else {
        inputs.Files = append(inputs.Files, filepath.Join(base, "missing.md"))
        inputs.Globs = append(inputs.Globs, filepath.Join(base, "api", "**", "*.json"))
      }
    }
    snapshot, err := normalizeLSPProjectInputSnapshot(inputs, root)
    if err != nil {
      t.Fatal(err)
    }
    source := &NativePluginSource{plugins: []NativeLSPPluginEntry{plugin}}
    source.storeProjectInputs(plugin, 1, snapshot)
    return source
  }
  data, config := publish(first, false), publish(first, true)
  watchers := projectInputFileWatchers(data.ProjectInputs())
  requireWatcher := func(label, base, pattern string) {
    t.Helper()
    for _, watcher := range watchers {
      if watcher.GlobPattern.BaseURI == projectInputFileURI(base) && watcher.GlobPattern.Pattern == pattern {
        return
      }
    }
    t.Errorf("missing watcher for %s at %s/%s", label, base, pattern)
  }
  requireWatcher("the directory link", parent, "current")
  for _, base := range []string{alias, first} {
    requireWatcher("missing file", base, "missing.md")
    requireWatcher("unmatched glob", base, "api/**/*.json")
  }
  if len(watchers) != 5 {
    t.Errorf("expected five distinct watches, got %#v", watchers)
  }
  changed := fileChangeTypeChanged
  unrelated := filepath.Join(first, "settings", "ignored.ts")
  if err := os.WriteFile(unrelated, nil, 0o600); err != nil {
    t.Fatal(err)
  }
  if config.ProjectInputReloadMatchesChange(testFileURI(unrelated), &changed) || !config.ProjectInputReloadFingerprintsAreCurrent() {
    t.Error("an uncounted name invalidated a narrowed selection")
  }
  if err := os.Remove(unrelated); err != nil {
    t.Fatal(err)
  }
  if err := os.Remove(alias); err != nil {
    t.Fatal(err)
  }
  point(second)
  uri := testFileURI(alias)
  if owners := data.ProjectInputOwnersForURI(uri); !slices.Equal(owners, []string{"linked-input\x000"}) || data.ProjectInputReloadMatchesChange(uri, &changed) {
    t.Errorf("replacing a data link should refresh its sole owner, got %q", owners)
  }
  if !config.ProjectInputReloadMatchesChange(uri, &changed) || config.ProjectInputReloadFingerprintsAreCurrent() || config.ProjectInputMatchesURI(uri) {
    t.Error("retargeting a selected link left its baseline current")
  }
  refreshed := publish(second, false)
  for _, suffix := range []string{"missing.md", "api/openapi.json"} {
    if !refreshed.ProjectInputMatchesURI(testFileURI(filepath.Join(second, suffix))) ||
      refreshed.ProjectInputMatchesURI(testFileURI(filepath.Join(first, suffix))) {
      t.Errorf("rediscovery did not move %s to its new target", suffix)
    }
  }
}
