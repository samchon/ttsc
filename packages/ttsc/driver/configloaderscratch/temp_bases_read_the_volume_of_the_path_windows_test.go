//go:build windows

package configloaderscratch

import (
  "os"
  "path/filepath"
  "testing"
)

// TestTempBasesReadTheVolumeOfThePath verifies that the exported selectors
// compare the volumes that Windows spells in the paths.
//
// The unit of the comparisons declares its volumes, so it would still pass if
// the exported selectors read none. A test machine may have one drive only.
// The extended form `\\?\C:\project` names a folder of that drive under another
// volume, `\\?\C:`, which no relative path from `C:` reaches.
//
//  1. Take a TEMP and an installation for a config named by its drive.
//  2. Name the same config in the extended form: a loader takes neither, and
//     private state takes both.
//
// @evidence contracts/testing.md#behavioral-verification Calls the exported selectors on real folders and compares the selected base or the refusal.
// @evidence contracts/testing.md#independent-expectations Windows gives the extended form a volume name of its own, and a loader must share the volume its config is named on.
// @evidence contracts/testing.md#distinguishing-cases One config under two spellings differs in nothing but its volume. A selector that finds every volume equal takes a base for both, and one that finds every volume different takes none.
// @evidence contracts/testing.md#execution-ownership This Windows Go unit calls the selectors in-process and writes only below its own temporary tree.
func TestTempBasesReadTheVolumeOfThePath(t *testing.T) {
  t.Parallel()
  root, err := canonicalDirectory(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  project, temp := filepath.Join(root, "project"), filepath.Join(root, "temp")
  for _, directory := range []string{filepath.Join(project, "node_modules"), temp} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  installation := filepath.Join(project, "node_modules", ".cache", "ttsc", "temp")
  config := filepath.Join(project, "lint.config.ts")
  for _, row := range []struct{ name, config, temp, installation string }{
    {"named by its drive", config, temp, installation},
    {"in the extended form", `\\?\` + config, "", ""},
  } {
    if got := SystemTempBase(row.config, temp); got != row.temp {
      t.Errorf("a loader of a config %s: selected TEMP %q, want %q", row.name, got, row.temp)
    }
    if got := SameVolumeInstallationTemp(row.config); got != row.installation {
      t.Errorf("a loader of a config %s: selected installation %q, want %q", row.name, got, row.installation)
    }
    if got := PrivateTempBase(row.config, temp); got != temp {
      t.Errorf("private state of a config %s: selected TEMP %q, want %q", row.name, got, temp)
    }
    if got := InstallationTemp(row.config); got != installation {
      t.Errorf("private state of a config %s: selected installation %q, want %q", row.name, got, installation)
    }
  }
}
