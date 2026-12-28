package lspserver

import (
  "os"
  "path/filepath"
  "reflect"
  "runtime"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestLSPProjectInputsKeepTheirFirstBaseline verifies that a later declaration
// does not hide a change that the session has not acted on.
//
// A refresh reads the present state. If that became the baseline, a link that
// moved or a directory that changed before the refresh would look unchanged, and
// the session would keep the outdated plugin.
//
//  1. Declare a selected file through a link, move the link and declare it
//     again: the selection is stale until the link points back.
//  2. Merge two producers that saw different targets of the link: neither target
//     makes the selection current.
//  3. Declare one directory twice with different entries: both entries count,
//     and the supplied digest, which covers neither, is replaced. A directory
//     that is declared once keeps the supplied digest.
//  4. Supply a file digest under the linked name only: it also counts for the
//     physical name. Without either name the declaration is refused.
//  5. Report the target of a link that is a selected directory: the selection
//     changed. A folder beside it and a URI without a file say nothing.
//
// @evidence contracts/testing.md#behavioral-verification The currentness and match results of the source follow each change of the real links and files.
// @evidence contracts/testing.md#independent-expectations The test moves the links and creates the files itself, so each expected result follows from its own step. The supplied digest is a literal.
// @evidence contracts/testing.md#distinguishing-cases The link points away, back and to a target that only one producer saw. The directory rows differ in the number of declarations, and the digest rows in the name of the key.
// @evidence contracts/testing.md#execution-ownership The unit normalizes and stores real declarations over a temporary folder. Links are junctions on Windows and symbolic links elsewhere, so no privilege is needed.
func TestLSPProjectInputsKeepTheirFirstBaseline(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  must := func(err error) {
    t.Helper()
    if err != nil {
      t.Fatal(err)
    }
  }
  route := filepath.Join(root, "route")
  point := func(link, target string) {
    t.Helper()
    if err := os.Remove(link); err != nil && !os.IsNotExist(err) {
      t.Fatal(err)
    }
    if runtime.GOOS == "windows" {
      must(windowsjunction.Create(link, target))
      return
    }
    must(os.Symlink(target, link))
  }
  first, second := filepath.Join(root, "first"), filepath.Join(root, "second")
  for _, directory := range []string{first, second} {
    must(os.Mkdir(directory, 0o755))
    must(os.WriteFile(filepath.Join(directory, "config.ts"), []byte("export {}"), 0o600))
  }
  linked := filepath.Join(route, "config.ts")
  declare := func(inputs LSPProjectInputSnapshot) LSPProjectInputSnapshot {
    t.Helper()
    inputs.Root = root
    snapshot, err := normalizeLSPProjectInputSnapshot(inputs, root)
    must(err)
    return snapshot
  }
  left := NativeLSPPluginEntry{Binary: "left", ProjectInputs: true}
  right := NativeLSPPluginEntry{Binary: "right", ProjectInputs: true}
  current := func(step string, source *NativePluginSource, want bool) {
    t.Helper()
    if source.ProjectInputReloadFingerprintsAreCurrent() != want {
      t.Errorf("%s: the selection is current: want %t", step, want)
    }
  }

  selected := LSPProjectInputSnapshot{ReloadFiles: []string{linked}}
  point(route, first)
  before := declare(selected)
  point(route, second)
  after, opposed := declare(selected), declare(selected)
  refreshed := &NativePluginSource{plugins: []NativeLSPPluginEntry{left}}
  refreshed.storeProjectInputs(left, 1, before)
  refreshed.storeProjectInputs(left, 2, after)
  merged := &NativePluginSource{plugins: []NativeLSPPluginEntry{left, right}}
  merged.storeProjectInputs(left, 1, declare(selected))
  merged.storeProjectInputs(right, 1, declare(selected))
  current("agreeing producers", merged, true)
  point(route, first)
  merged = &NativePluginSource{plugins: []NativeLSPPluginEntry{left, right}}
  merged.storeProjectInputs(left, 1, declare(selected))
  // The source owns what it stores and gave after the first baseline.
  merged.storeProjectInputs(right, 1, opposed)
  current("the link points back", refreshed, true)
  current("disagreeing producers", merged, false)
  point(route, second)
  current("the moved link", refreshed, false)
  current("the other target", merged, false)

  settings := filepath.Join(root, "settings")
  must(os.Mkdir(settings, 0o755))
  digest := strings.Repeat("0a", 32)
  entries := map[string][]string{settings: {"a.ts"}, settings + "/": {"b.ts"}}
  store := func(directories ...string) *NativePluginSource {
    t.Helper()
    source := &NativePluginSource{plugins: []NativeLSPPluginEntry{left}}
    source.storeProjectInputs(left, 1, declare(LSPProjectInputSnapshot{
      ReloadDirectories: directories, ReloadDirectoryEntries: entries,
      ReloadDirectoryDigests: map[string]string{settings: digest},
    }))
    return source
  }
  current("a directory declared once", store(settings), false)
  united := store(settings, settings+"/")
  current("a directory declared twice", united, true)
  for range 2 {
    counted := united.ProjectInputs().ReloadDirectoryEntries
    if len(counted) != 1 {
      t.Fatalf("one directory has the entries %q", counted)
    }
    for key, names := range counted {
      if !reflect.DeepEqual(names, []string{"a.ts", "b.ts"}) {
        t.Errorf("the directory counts %q", names)
      }
      counted[key][0] = "changed"
    }
  }
  must(os.WriteFile(filepath.Join(settings, "c.ts"), nil, 0o600))
  current("an entry that nobody counts", united, true)
  must(os.WriteFile(filepath.Join(settings, "b.ts"), nil, 0o600))
  current("an entry of the second declaration", united, false)

  supplied := selected
  supplied.ReloadFileDigests = map[string]string{linked: digest}
  for location, value := range declare(supplied).ReloadFileDigests {
    if value != digest {
      t.Errorf("%s has the digest %s", location, value)
    }
  }
  supplied.Root, supplied.ReloadFileDigests = root, map[string]string{settings: digest}
  if _, err := normalizeLSPProjectInputSnapshot(supplied, root); err == nil || !strings.Contains(err.Error(), "is missing its selection fingerprint") {
    t.Errorf("a file without a digest returned %v", err)
  }

  target, alias := filepath.Join(root, "target"), filepath.Join(root, "alias")
  must(os.Mkdir(target, 0o755))
  point(alias, target)
  source := &NativePluginSource{plugins: []NativeLSPPluginEntry{left}}
  source.storeProjectInputs(left, 1, declare(LSPProjectInputSnapshot{ReloadDirectories: []string{alias}}))
  for uri, want := range map[string]bool{
    testFileURI(target): true,
    testFileURI(first):  false,
    "untitled:Untitled": false,
  } {
    if source.ProjectInputReloadMatchesChange(uri, nil) != want || source.ProjectInputReloadMatchesURI(uri) != want {
      t.Errorf("a change of %s changes the selection: want %t", uri, want)
    }
    if owners := source.ProjectInputOwnersForURI(uri); len(owners) != 0 {
      t.Errorf("%s is data of %q", uri, owners)
    }
  }
}
