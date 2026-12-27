package lspserver

import (
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestLSPProjectInputsFollowIntermediateLinks verifies that moving an
// intermediate directory can change a lookup without changing any file.
//
//  1. Declare distinct owners through two links to identical trees.
//  2. Move the inner link and check registration, ownership and restart.
//  3. Repeat with an absent target and a cycle.
//
// @evidence contracts/testing.md#behavioral-verification Native links feed the normalized snapshots, editor watcher descriptors, owner queries and selection comparisons before and after a replacement.
// @evidence contracts/testing.md#independent-expectations The fixture names the watched entries and expected contributor keys. Both configuration files contain identical bytes.
// @evidence contracts/testing.md#distinguishing-cases A file and a glob share a route with a reload file. A separate directory declaration tests topology alone. An unrelated producer stays outside the route.
// @evidence contracts/testing.md#execution-ownership This Go unit owns temporary trees and creates Windows junctions or relative symbolic links in process. It runs no editor or plugin.
func TestLSPProjectInputsFollowIntermediateLinks(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  link := func(name, target string) {
    t.Helper()
    location := filepath.Join(root, name)
    if runtime.GOOS == "windows" {
      if err := windowsjunction.Create(location, filepath.Join(root, target)); err != nil {
        t.Fatal(err)
      }
    } else if err := os.Symlink(target, location); err != nil {
      t.Fatal(err)
    }
  }
  for _, name := range []string{"first", "second"} {
    if err := os.MkdirAll(filepath.Join(root, name, "settings"), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(filepath.Join(root, name, "config.ts"), []byte("export {}"), 0o600); err != nil {
      t.Fatal(err)
    }
  }
  link("route", "first")
  link("current", "route")
  publish := func(name string, selectionDirectory bool) *NativePluginSource {
    t.Helper()
    base := filepath.Join(root, name)
    source := &NativePluginSource{}
    add := func(binary string, inputs LSPProjectInputSnapshot) {
      t.Helper()
      plugin := NativeLSPPluginEntry{Binary: binary, ProjectInputs: true, ProjectDiagnostics: true}
      source.plugins = append(source.plugins, plugin)
      inputs.Root = root
      snapshot, err := normalizeLSPProjectInputSnapshot(inputs, root)
      if err != nil {
        t.Fatal(err)
      }
      source.storeProjectInputs(plugin, 1, snapshot)
    }
    if selectionDirectory {
      add("directory", LSPProjectInputSnapshot{ReloadDirectories: []string{filepath.Join(base, "settings")}})
    } else {
      add("file", LSPProjectInputSnapshot{
        Files:       []string{filepath.Join(base, "missing.md")},
        ReloadFiles: []string{filepath.Join(base, "config.ts")},
      })
      add("glob", LSPProjectInputSnapshot{Globs: []string{filepath.Join(base, "api", "**", "*.json")}})
    }
    add("other", LSPProjectInputSnapshot{Files: []string{filepath.Join(root, "other.md")}})
    return source
  }
  checkWatch := func(source *NativePluginSource, name string) {
    t.Helper()
    count := 0
    for _, watcher := range projectInputFileWatchers(source.ProjectInputs()) {
      if watcher.GlobPattern.BaseURI == projectInputFileURI(root) && watcher.GlobPattern.Pattern == name {
        count++
      }
    }
    if count != 1 {
      t.Errorf("expected one watcher for %s, got %d", name, count)
    }
  }
  inputs, directory := publish("current", false), publish("current", true)
  for _, source := range []*NativePluginSource{inputs, directory} {
    checkWatch(source, "current")
    checkWatch(source, "route")
    if !source.ProjectInputReloadFingerprintsAreCurrent() {
      t.Fatal("unchanged linked selection was stale")
    }
  }
  route := filepath.Join(root, "route")
  if err := os.Remove(route); err != nil {
    t.Fatal(err)
  }
  link("route", "second")
  changed := fileChangeTypeChanged
  for _, source := range []*NativePluginSource{inputs, directory} {
    if !source.ProjectInputReloadMatchesChange(testFileURI(route), &changed) ||
      !source.ProjectInputReloadMatchesURI(testFileURI(route)) || source.ProjectInputReloadFingerprintsAreCurrent() {
      t.Error("equal contents hid an intermediate selection change")
    }
  }
  want := []string{"file\x000", "glob\x000"}
  if owners := inputs.ProjectInputOwnersForURI(testFileURI(route)); !slices.Equal(owners, want) ||
    directory.ProjectInputMatchesURI(testFileURI(route)) {
    t.Errorf("unexpected intermediate link owners %q", owners)
  }
  fresh := publish("current", false)
  for _, suffix := range []string{"missing.md", "api/doc.json"} {
    if fresh.ProjectInputMatchesURI(testFileURI(filepath.Join(root, "first", suffix))) ||
      !fresh.ProjectInputMatchesURI(testFileURI(filepath.Join(root, "second", suffix))) {
      t.Errorf("rediscovery retained the wrong target for %s", suffix)
    }
  }
  link("dangling", "absent")
  dangling := publish("dangling", false)
  checkWatch(dangling, "dangling")
  checkWatch(dangling, "absent")
  if !dangling.ProjectInputReloadFingerprintsAreCurrent() {
    t.Error("stable missing link target appeared changed")
  }
  if err := os.Mkdir(filepath.Join(root, "absent"), 0o755); err != nil {
    t.Fatal(err)
  }
  if dangling.ProjectInputReloadFingerprintsAreCurrent() {
    t.Error("creating an empty link target left the selection current")
  }
  link("left", "right")
  link("right", "left")
  cycle := publish("left", false)
  for _, name := range []string{"left", "right"} {
    checkWatch(cycle, name)
    if owners := cycle.ProjectInputOwnersForURI(testFileURI(filepath.Join(root, name))); !slices.Equal(owners, want) {
      t.Errorf("lost owners for cyclic entry %s: %q", name, owners)
    }
  }
}
