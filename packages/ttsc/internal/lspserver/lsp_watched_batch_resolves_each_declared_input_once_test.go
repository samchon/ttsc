package lspserver

import (
  "fmt"
  "path/filepath"
  "testing"
)

// TestLSPWatchedBatchResolvesEachDeclaredInputOnce verifies the filesystem work
// of a watched-file batch grows with its changes, not with changes times
// declared inputs (#2327).
//
// Each change resolved every declared path again, and on Windows opened every
// ancestor directory of each, on the goroutine that reads the editor's
// messages. A branch switch therefore blocked the editor.
//
//  1. Declare few and many files, globs and reload inputs for one contributor.
//  2. Match unrelated changes through the matchers a Proxy batch uses, and
//     count the questions that reach the filesystem.
//  3. Require one more change to cost the same number under both declarations.
//  4. Require the shared matchers to answer as a matcher of a single URI does.
//
// @evidence contracts/testing.md#behavioral-verification The Proxy's own matchers answer reload, owner and membership questions over real temporary paths, and their probes count the questions asked.
// @evidence contracts/testing.md#independent-expectations Equal costs follow from the declared paths having been resolved by the first change. Each expected owner is the declaration the case wrote.
// @evidence contracts/testing.md#distinguishing-cases Few and many declarations separate the two factors; a declared file, a globbed file, a reload file and an unrelated file each keep their verdict in one batch.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over an owned temporary directory; no sidecar or editor starts.
func TestLSPWatchedBatchResolvesEachDeclaredInputOnce(t *testing.T) {
  // declared publishes count inputs of each kind for one contributor.
  declared := func(count int) (*NativePluginSource, string) {
    root := t.TempDir()
    plugin := NativeLSPPluginEntry{Binary: "ttsc-watched-batch", ProjectInputs: true}
    source := &NativePluginSource{plugins: []NativeLSPPluginEntry{plugin}}
    inputs := LSPProjectInputSnapshot{Root: root, ReloadDirectories: []string{filepath.Join(root, "reload")}}
    for index := range count {
      name := fmt.Sprint(index)
      inputs.Files = append(inputs.Files, filepath.Join(root, "docs", name+".md"))
      inputs.Globs = append(inputs.Globs, filepath.Join(root, "api", name, "*.json"))
      inputs.ReloadFiles = append(inputs.ReloadFiles, filepath.Join(root, "config", name+".ts"))
    }
    snapshot, err := normalizeLSPProjectInputSnapshot(inputs, root)
    if err != nil {
      t.Fatal(err)
    }
    source.storeProjectInputs(plugin, 1, snapshot)
    return source, root
  }
  // match asks what a batch asks of one change.
  match := func(matchers any, location string) string {
    uri := testFileURI(location)
    reload := projectInputReloadMatchesChange(matchers, uri, nil)
    scope, matched := projectInputOwnerScope(matchers, uri)
    return fmt.Sprint(reload, matched, scope.list())
  }
  // cost is what one more change to an unrelated file asks the filesystem.
  cost := func(count int) int {
    source, root := declared(count)
    view, ok := (&Proxy{source: source}).projectInputMatchers().(*projectInputView)
    if !ok {
      t.Fatal("a native source is matched without a view")
    }
    match(view, filepath.Join(root, "src", "first.ts"))
    before := view.probes.asked
    match(view, filepath.Join(root, "src", "second.ts"))
    return view.probes.asked - before
  }
  few, many := cost(1), cost(20)
  if few == 0 || few != many {
    t.Fatalf("one more change asks %d questions with few declared inputs and %d with many", few, many)
  }

  source, root := declared(3)
  matchers := (&Proxy{source: source}).projectInputMatchers()
  owner := "[" + pluginKey(source.plugins[0]) + "]"
  for _, c := range []struct{ location, want string }{
    {filepath.Join(root, "docs", "1.md"), "false true " + owner},
    {filepath.Join(root, "api", "2", "openapi.json"), "false true " + owner},
    {filepath.Join(root, "config", "0.ts"), "true false []"},
    {filepath.Join(root, "src", "main.ts"), "false false []"},
  } {
    if got := match(matchers, c.location); got != c.want {
      t.Errorf("%s in a batch: %q, want %q", c.location, got, c.want)
    }
    if got := match(source, c.location); got != c.want {
      t.Errorf("%s alone: %q, want %q", c.location, got, c.want)
    }
  }
}
