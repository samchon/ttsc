package configloaderscratch

import (
  "os"
  "path/filepath"
  "runtime"
  "strings"
  "testing"
)

// TestTempBasesNeedExistingFolders verifies the folders that no selector may
// offer to a config loader.
//
// The loader writes into the folder that it gets and removes it later. A base
// that is missing, is a file or holds the config itself would fail the load or
// write into the project.
//
//  1. Select from a usable machine once with each kind of base, as the control.
//  2. Take away one folder at a time, and require no base.
//  3. Compare a folder with a missing one, in both directions. Neither holds the
//     other, and only a system that opens both folders reports the missing one.
//  4. Leave the installation as the only base, and require the loader in it.
//
// @evidence contracts/testing.md#behavioral-verification The selected paths, or the empty answer, and the folder that the allocator created.
// @evidence contracts/testing.md#independent-expectations Every expected folder is one that the test made.
// @evidence contracts/testing.md#distinguishing-cases Each refused row differs from a control that selects a base in one folder only. The unwritable installation counts only for a user whom permissions bind.
// @evidence contracts/testing.md#execution-ownership The unit calls the selectors over a temporary folder with an authored machine value. Nothing outside that folder is written.
func TestTempBasesNeedExistingFolders(t *testing.T) {
  root, err := canonicalDirectory(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  folder := func(names ...string) string {
    t.Helper()
    path := filepath.Join(append([]string{root}, names...)...)
    if err := os.MkdirAll(path, 0o755); err != nil {
      t.Fatal(err)
    }
    return path
  }
  machine := tempMachine{volumeOf: filepath.VolumeName}
  outer := folder("outer")
  store, identities := folder("store"), folder("store", "identities")
  temp, missing := folder("temp"), filepath.Join(root, "missing")
  config := filepath.Join(folder("outer", "project"), "lint.config.ts")
  lost := filepath.Join(missing, "lint.config.ts")
  held := filepath.Join(folder("store", "identities", "held"), "lint.config.ts")
  file := filepath.Join(root, "file")
  if err := os.WriteFile(file, nil, 0o600); err != nil {
    t.Fatal(err)
  }

  for _, row := range []struct{ name, config, temp, want string }{
    {"a TEMP that holds the config", config, outer, identities},
    {"a config in a missing folder", lost, outer, ""},
    {"a missing TEMP", config, missing, ""},
    {"a store that holds the config", held, root, ""},
  } {
    if got := machine.identityTempBase(row.config, row.temp, store); got != row.want {
      t.Errorf("identities, %s: selected %q, want %q", row.name, got, row.want)
    }
  }
  for _, row := range []struct{ name, config, temp, want string }{
    {"a TEMP beside the config", config, temp, temp},
    {"a config in a missing folder", lost, temp, ""},
    {"a missing TEMP", config, missing, ""},
    {"a relative TEMP", config, "temp", ""},
    {"a file as TEMP", config, file, ""},
  } {
    if got := machine.systemTempBase(row.config, row.temp); got != row.want {
      t.Errorf("TEMP, %s: selected %q, want %q", row.name, got, row.want)
    }
  }
  // Windows compares the spelling of two folders. Elsewhere both are opened,
  // and a missing one cannot be.
  comparesSpelling := runtime.GOOS == "windows"
  for _, row := range []struct {
    name, base, child string
    inside, known     bool
  }{
    {"a parent", outer, filepath.Dir(config), true, true},
    {"a sibling", temp, outer, false, true},
    {"a missing base", missing, outer, false, comparesSpelling},
    {"a missing child", outer, missing, false, comparesSpelling},
  } {
    if inside, err := containsDirectory(row.base, row.child); inside != row.inside || (err == nil) != row.known {
      t.Errorf("%s holds the folder: %t, %v", row.name, inside, err)
    }
  }

  if got := InstallationTemp(lost); got != "" {
    t.Errorf("an installation of a missing folder: %q", got)
  }
  renamed := folder("renamed")
  linkDirectory(t, folder("modules"), filepath.Join(renamed, "node_modules"))
  if got := InstallationTemp(filepath.Join(renamed, "lint.config.ts")); got != "" {
    t.Errorf("an installation of another name: %q", got)
  }
  if entries, err := os.ReadDir(filepath.Join(root, "modules")); err != nil || len(entries) != 0 {
    t.Errorf("an installation of another name was written: %v, %v", entries, err)
  }
  closed := folder("closed", "node_modules")
  if err := os.Chmod(closed, 0o500); err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() { _ = os.Chmod(closed, 0o755) })
  if probe, err := os.MkdirTemp(closed, "probe"); err == nil {
    // Windows, and a user such as root, may write here all the same.
    _ = os.Remove(probe)
  } else if got := InstallationTemp(filepath.Join(filepath.Dir(closed), "lint.config.ts")); got != "" {
    t.Errorf("an installation that cannot be written: %q", got)
  }

  installed := folder("installed", "node_modules")
  created, err := createLoaderTempDir(filepath.Join(filepath.Dir(installed), "lint.config.ts"), "", "", "", "loader-")
  if err != nil {
    t.Fatal(err)
  }
  if filepath.Dir(created) != filepath.Join(installed, ".cache", "ttsc", "temp") || !strings.HasPrefix(filepath.Base(created), "loader-") {
    t.Errorf("without a TEMP the loader lies at %q", created)
  }
}
