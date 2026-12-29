package lspserver

import (
  "os"
  "path/filepath"
  "reflect"
  "strings"
  "testing"
)

// TestLSPADeclaredPathKeepsItsNameBeforeASeparator verifies that a path which
// ends in a separator is declared as the path without it.
//
// A rule can join its folder with an empty name. Taken for an entry of itself,
// `settings/` became `settings/settings`. The session watched a directory that
// does not exist, and refused the digest that its producer supplied.
//
//  1. Declare a directory plainly, with separators behind it and through a dot,
//     and require the same reload directories.
//  2. Do the same beside a supplied digest, and require that it is accepted.
//  3. Declare a file with a separator behind it, and require the plain file.
//
// @evidence contracts/testing.md#behavioral-verification normalizeLSPProjectInputSnapshot reads the declarations and returns what the session watches and compares.
// @evidence contracts/testing.md#independent-expectations One folder and one file exist below the root, so the declarations can name nothing else.
// @evidence contracts/testing.md#distinguishing-cases The spellings differ in what follows the name alone. A supplied digest reaches the refusal, and a missing one the invented directory.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over one temporary folder; it starts no process.
func TestLSPADeclaredPathKeepsItsNameBeforeASeparator(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  settings, config := filepath.Join(root, "settings"), filepath.Join(root, "config.ts")
  if err := os.Mkdir(settings, 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(config, []byte("export {}"), 0o600); err != nil {
    t.Fatal(err)
  }
  digest := strings.Repeat("0a", 32)
  for _, ending := range []string{"", "/", "//", string(filepath.Separator), "/."} {
    for _, digests := range []map[string]string{nil, {settings: digest}} {
      snapshot, err := normalizeLSPProjectInputSnapshot(LSPProjectInputSnapshot{
        Root: root, ReloadDirectories: []string{settings + ending}, ReloadDirectoryDigests: digests,
      }, root)
      if err != nil {
        t.Errorf("a directory ending in %q was refused: %v", ending, err)
        continue
      }
      if want := []string{filepath.ToSlash(settings)}; !reflect.DeepEqual(snapshot.ReloadDirectories, want) {
        t.Errorf("a directory ending in %q declares %q, want %q", ending, snapshot.ReloadDirectories, want)
      }
      for location, value := range snapshot.ReloadDirectoryDigests {
        if digests != nil && value != digest {
          t.Errorf("a directory ending in %q has the digest %s at %s", ending, value, location)
        }
      }
    }
  }
  snapshot, err := normalizeLSPProjectInputSnapshot(LSPProjectInputSnapshot{Root: root, ReloadFiles: []string{config + "/"}}, root)
  if want := []string{filepath.ToSlash(config)}; err != nil || !reflect.DeepEqual(snapshot.ReloadFiles, want) {
    t.Errorf("a file ending in a separator declares %q, %v, want %q", snapshot.ReloadFiles, err, want)
  }
}
