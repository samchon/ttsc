package linthost

import (
  "path/filepath"
  "testing"
)

// TestFindLintConfigFileDiscoversNearestAncestor verifies that when no config file exists in
// the tsconfig directory itself, discovery climbs up to the nearest ancestor that contains one.
//
// Monorepo packages frequently share a root lint config but have per-package tsconfigs. The
// absent local config must not stop discovery before the shared root is reached.
// The working directory is a second origin of the search, so it stands elsewhere. A search that
// never leaves the tsconfig directory would otherwise still find the root config from there.
//
// 1. Place a lint.config.mjs at the repo root and a tsconfig inside packages/app.
// 2. Call findLintConfigFile with an empty, unrelated cwd and the absolute path of that tsconfig.
// 3. Assert the root lint.config.mjs is discovered.
//
// @evidence contracts/testing.md#behavioral-verification findLintConfigFile returns the shared root config when packages/app contains only its tsconfig. The working directory is an unrelated empty folder, so only the climb from the tsconfig directory reaches the config.
// @evidence contracts/testing.md#independent-expectations The authored nested layout has exactly one recognized lint.config.mjs at its ancestor; the literal fixture root establishes the expected selected path independently of the search.
// @evidence contracts/testing.md#distinguishing-cases Owns the missing-local/present-ancestor branch; nearest-directory and outside-cwd priority have separate tests.
// @evidence contracts/testing.md#execution-ownership This discoverable Go entry clears the explicit launcher-origin channel with automatic restoration, then supplies a temporary root config, a nested tsconfig and a separate working directory to findLintConfigFile. It observes the selected path directly in the shared lint process; the discovered script contents are not evaluated or compiled.
func TestFindLintConfigFileDiscoversNearestAncestor(t *testing.T) {
  t.Setenv(pluginConfigDirEnv, "")
  dir := t.TempDir()
  nested := filepath.Join(dir, "packages", "app")
  writeFile(t, filepath.Join(dir, "lint.config.mjs"), "export default {};")
  writeFile(t, filepath.Join(nested, "tsconfig.json"), "{}")

  discovered, err := findLintConfigFile(t.TempDir(), filepath.Join(nested, "tsconfig.json"))
  if err != nil {
    t.Fatalf("findLintConfigFile: %v", err)
  }
  if discovered != filepath.Join(dir, "lint.config.mjs") {
    t.Fatalf("unexpected discovery path: %s", discovered)
  }
}
