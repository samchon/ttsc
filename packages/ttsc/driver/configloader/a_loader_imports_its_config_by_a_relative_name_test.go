package configloader

import (
  "path/filepath"
  "testing"
)

// TestALoaderImportsItsConfigByARelativeName verifies the name by which the
// loader imports a config.
//
// Without a dot at its start the name stands for a package, so a config below the
// folder would be looked for in `node_modules`.
//
//  1. Ask for the name from beside, above and below the config.
//  2. Compare the name.
//
// @evidence contracts/testing.md#behavioral-verification The text that the loader imports is compared.
// @evidence contracts/testing.md#independent-expectations Each name is written out with slashes.
// @evidence contracts/testing.md#distinguishing-cases A folder whose own name begins with two dots differs from the folder above.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over paths. Nothing is read.
func TestALoaderImportsItsConfigByARelativeName(t *testing.T) {
  root := t.TempDir()
  config := filepath.Join(root, "project", "plugin.config.ts")
  for _, row := range []struct{ folder, config, want string }{
    {filepath.Join(root, "project"), config, "./plugin.config.ts"},
    {root, config, "./project/plugin.config.ts"},
    {filepath.Join(root, "loader"), config, "../project/plugin.config.ts"},
    {root, filepath.Join(root, "..project", "plugin.config.ts"), "./..project/plugin.config.ts"},
  } {
    if got, err := importSpecifier(row.folder, row.config); err != nil || got != row.want {
      t.Errorf("%s from %s: %q and %v, want %q", row.config, row.folder, got, err, row.want)
    }
  }
}
