package lspserver

import (
  "os"
  "path/filepath"
  "testing"
)

// TestLSPProjectInputsMeetChangesInAnotherLetterCase verifies that a change
// finds the input a plugin declared in another letter case, wherever the disk
// takes both names for one file (samchon/ttsc#3711).
//
// macOS and Windows report the stored name. macOS resolves a path without
// correcting the letter case, so an edit of rules.json was lost to a plugin that
// had declared Rules.json.
//
//  1. Ask the disk whether another letter case leads to the same file.
//  2. Declare a file, a glob and a reload file in that spelling. Report the
//     stored names, once with the files present and once after their removal.
//  3. Require an owner and a reload where the disk ignores the case, and neither
//     where it does not. A neighbour belongs to nobody.
//
// @evidence contracts/testing.md#behavioral-verification NativePluginSource names the owners of a change and decides on a reload over real files.
// @evidence contracts/testing.md#independent-expectations The disk itself says whether the declared name opens the stored file.
// @evidence contracts/testing.md#distinguishing-cases An exact file, a file below a glob, a reload file and a neighbour are reported before and after a removal.
// @evidence contracts/testing.md#execution-ownership A Go unit over files in its own temporary folder. No plugin starts.
func TestLSPProjectInputsMeetChangesInAnotherLetterCase(t *testing.T) {
  root := t.TempDir()
  stored := map[string]string{}
  for name, relative := range map[string]string{"file": "rules.json", "glob": "docs/spec.md", "reload": "plugin.json", "neighbour": "docs/spec.txt"} {
    stored[name] = filepath.Join(root, filepath.FromSlash(relative))
    if err := os.MkdirAll(filepath.Dir(stored[name]), 0o755); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(stored[name], []byte("{}\n"), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  declared := func(relative string) string { return filepath.ToSlash(filepath.Join(root, relative)) }
  _, err := os.Stat(declared("Rules.json"))
  ignores := err == nil

  plugin := NativeLSPPluginEntry{Binary: "ttsc-no-such-spelling-sidecar", Name: "@ttsc/spelling", ProjectDiagnostics: true, ProjectInputs: true}
  source := &NativePluginSource{plugins: []NativeLSPPluginEntry{plugin}}
  source.storeProjectInputs(plugin, 1, LSPProjectInputSnapshot{
    Root:        filepath.ToSlash(root),
    Files:       []string{declared("Rules.json")},
    Globs:       []string{declared("Docs/*.md")},
    ReloadFiles: []string{declared("Plugin.json")},
  })
  for _, step := range []string{"present", "removed"} {
    if step == "removed" {
      for _, location := range stored {
        if err := os.Remove(location); err != nil {
          t.Fatal(err)
        }
      }
    }
    for name, location := range stored {
      owned := ignores && (name == "file" || name == "glob")
      if owners := source.ProjectInputOwnersForURI(testFileURI(location)); (len(owners) == 1) != owned {
        t.Errorf("%s %s: owners %q, want an owner: %t", step, name, owners, owned)
      }
      reloads := ignores && name == "reload"
      if got := source.ProjectInputReloadMatchesChange(testFileURI(location), nil); got != reloads {
        t.Errorf("%s %s: reload %t, want %t", step, name, got, reloads)
      }
    }
  }
}
