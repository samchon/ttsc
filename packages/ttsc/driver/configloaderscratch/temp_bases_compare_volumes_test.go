package configloaderscratch

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestTempBasesCompareVolumes verifies which temporary bases a config loader
// can use when the config and the base lie on different volumes.
//
// A loader on another volume cannot import the config by a relative path
// (#305). A test machine with one volume cannot show that, so the selectors
// read volumes from a machine value, and this fixture's machine declares some
// of its folders to lie on another volume. Two of them lie below a folder of
// the config's volume, as a mounted volume does. A selector that forgets to
// compare the volumes would then see one folder inside the other.
//
//  1. Select the record store's identities when TEMP lies on another volume, and
//     when the config's folder is a link to another volume.
//  2. Refuse a record store on another volume, whether it is named directly,
//     through a link, or beside a config that a link leads to.
//  3. Take a TEMP on another volume for private state only, and one on the
//     config's volume for a loader as well.
//  4. Take an installation that a link leads to on another volume for private
//     state only.
//
// @evidence contracts/testing.md#behavioral-verification Calls the selectors of a declared machine on authored directories and links and compares the selected base or the refusal. The exported selectors call the same methods on thisMachine, whose volumes TestTempBasesReadTheVolumeOfThePath covers.
// @evidence contracts/testing.md#independent-expectations The fixture declares which folders lie on another volume, and the rule that a loader shares the volume its config is named on gives each expected base.
// @evidence contracts/testing.md#distinguishing-cases Each kind of base is offered on the config's volume and on another. A config and a TEMP on another volume lie lexically inside the folder they are compared with, so only the comparison of volumes separates them.
// @evidence contracts/testing.md#execution-ownership This Go unit runs in-process on every platform and writes only below its own temporary tree.
func TestTempBasesCompareVolumes(t *testing.T) {
  t.Parallel()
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
  project, store, identities := folder("project"), folder("store"), folder("store", "identities")
  temp := folder("temp")
  foreignConfig := folder("store", "identities", "foreign-config")
  foreignTemp := folder("project", "foreign-temp")
  foreignStore := folder("foreign-store")
  folder("foreign-store", "identities")
  foreignModules := folder("foreign-installation", "node_modules")
  machine := tempMachine{home: accountHome(), volumeOf: func(path string) string {
    for _, foreign := range []string{foreignConfig, foreignTemp, foreignStore, filepath.Dir(foreignModules)} {
      if path == foreign || strings.HasPrefix(path, foreign+string(filepath.Separator)) {
        return "other"
      }
    }
    return "own"
  }}
  link := func(name, target string) string {
    path := filepath.Join(root, name)
    linkDirectory(t, target, path)
    return path
  }
  config := filepath.Join(project, "lint.config.ts")
  linkedConfig := filepath.Join(link("linked-config", foreignConfig), "lint.config.ts")
  linkedStore := link("linked-store", foreignStore)

  for _, row := range []struct{ name, config, temp, store, want string }{
    {"TEMP on another volume", config, foreignTemp, store, identities},
    {"TEMP on the config's volume", config, temp, store, ""},
    {"a config that a link leads to", linkedConfig, foreignTemp, store, identities},
    {"a store on the volume that link leads to", linkedConfig, foreignTemp, foreignStore, ""},
    {"a store on another volume", config, foreignTemp, foreignStore, ""},
    {"a store that a link leads to", config, foreignTemp, linkedStore, ""},
  } {
    if got := machine.identityTempBase(row.config, row.temp, row.store); got != row.want {
      t.Errorf("identities, %s: selected %q, want %q", row.name, got, row.want)
    }
  }

  for _, row := range []struct{ name, temp, private, loader string }{
    {"the config's volume", temp, temp, temp},
    {"another volume", foreignTemp, foreignTemp, ""},
  } {
    if got := machine.privateTempBase(config, row.temp); got != row.private {
      t.Errorf("private state in a TEMP on %s: selected %q, want %q", row.name, got, row.private)
    }
    if got := machine.systemTempBase(config, row.temp); got != row.loader {
      t.Errorf("a loader in a TEMP on %s: selected %q, want %q", row.name, got, row.loader)
    }
  }

  crossed := filepath.Join(folder("crossed"), "lint.config.ts")
  linkDirectory(t, foreignModules, filepath.Join(filepath.Dir(crossed), "node_modules"))
  want := filepath.Join(foreignModules, ".cache", "ttsc", "temp")
  if got := InstallationTemp(crossed); got != want {
    t.Errorf("private state in an installation on another volume: selected %q, want %q", got, want)
  }
  if got := machine.sameVolumeInstallationTemp(crossed); got != "" {
    t.Errorf("a loader in an installation on another volume: selected %q", got)
  }
}
