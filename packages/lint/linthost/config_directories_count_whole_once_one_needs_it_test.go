//go:build !js || !wasm

package linthost

import (
  "path/filepath"
  "slices"
  "testing"

  publicrule "github.com/samchon/ttsc/packages/lint/rule"
)

// TestConfigDirectoriesCountWholeOnceOneNeedsIt verifies that a directory whose
// every entry decides for one contributor is not watched by the names another
// contributor asked for.
//
//  1. Add one directory in every order of a whole and a narrowed record. Only
//     narrowed records keep names, and they unite them.
//  2. Publish one directory under a link and its own path, with names on both,
//     on one or on the other. The target takes the union and the link
//     keeps its own selection for a future retarget.
//
// @evidence contracts/testing.md#behavioral-verification The store collects the records of config evaluations, and the project inputs publish what a watch may ignore.
// @evidence contracts/testing.md#independent-expectations A file with an unlisted name can decide for the contributor that needs the whole directory, so no list of names may stand.
// @evidence contracts/testing.md#distinguishing-cases A whole record first, last and between two narrowed ones, and a link that sorts before and after its target, each meet a narrowed record in another order.
// @evidence contracts/testing.md#execution-ownership Records are added in process, and one directory on disk has two links.
func TestConfigDirectoriesCountWholeOnceOneNeedsIt(t *testing.T) {
  root := realProjectPath(t.TempDir())
  target := filepath.Join(root, "m-target")
  writeFile(t, filepath.Join(target, "file.ts"), "")
  first, last := filepath.Join(root, "a-link"), filepath.Join(root, "z-link")
  linkWorkspaceDirectory(t, first, target)
  linkWorkspaceDirectory(t, last, target)
  collect := func(records ...map[string][]string) *ConfigStore {
    t.Helper()
    store, err := collectConfigStore(map[string]any{"rules": map[string]any{}}, root, "")
    if err != nil {
      t.Fatal(err)
    }
    for _, record := range records {
      for directory, names := range record {
        entries := map[string][]string{}
        if names != nil {
          entries[directory] = names
        }
        appendConfigDirectories(store, []string{directory}, entries)
      }
    }
    return store
  }

  whole := map[string][]string{target: nil}
  one, two := map[string][]string{target: {"b", "a"}}, map[string][]string{target: {"c", "a"}}
  for _, row := range []struct {
    name    string
    records []map[string][]string
    want    []string
  }{
    {name: "names twice", records: []map[string][]string{one, two}, want: []string{"a", "b", "c"}},
    {name: "whole, names", records: []map[string][]string{whole, one}},
    {name: "names, whole", records: []map[string][]string{one, whole}},
    {name: "names, whole, names", records: []map[string][]string{one, whole, two}},
  } {
    store := collect(row.records...)
    if got := store.ConfigDirectoryEntries()[target]; !slices.Equal(got, row.want) {
      t.Errorf("%s: names = %v, want %v", row.name, got, row.want)
    }
    if got := store.ConfigDirectories(); !slices.Equal(got, []string{target}) {
      t.Errorf("%s: directories = %v, want one", row.name, got)
    }
  }

  published := filepath.ToSlash(target)
  for _, link := range []string{first, last} {
    for _, row := range []struct {
      name         string
      linked, real []string
      want         []string
    }{
      {name: "names on both", linked: []string{"b"}, real: []string{"a"}, want: []string{"a", "b"}},
      {name: "names on the link", linked: []string{"b"}},
      {name: "names on the target", real: []string{"a"}},
      {name: "no names"},
    } {
      store := collect(map[string][]string{link: row.linked}, map[string][]string{target: row.real})
      snapshot, err := collectProjectInputs(store, publicrule.ProjectIdentity{PhysicalProjectRoot: root})
      if err != nil {
        t.Fatal(err)
      }
      declared := filepath.ToSlash(link)
      directories := []string{published, declared}
      slices.Sort(directories)
      if !slices.Equal(snapshot.ReloadDirectories, directories) {
        t.Errorf("%s through %s: directories = %v, want %v", row.name, filepath.Base(link), snapshot.ReloadDirectories, directories)
      }
      if got := snapshot.ReloadDirectoryEntries[declared]; !slices.Equal(got, row.linked) {
        t.Errorf("%s through %s: link names = %v, want %v", row.name, filepath.Base(link), got, row.linked)
      }
      if got := snapshot.ReloadDirectoryEntries[published]; !slices.Equal(got, row.want) {
        t.Errorf("%s through %s: names = %v, want %v", row.name, filepath.Base(link), got, row.want)
      }
    }
  }
}
