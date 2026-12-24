package banner_test

import (
  "path/filepath"
  "strings"
  "testing"

  shared "github.com/samchon/ttsc/packages/banner/test/internal/shared"
)

// TestConfigPathDiscovery verifies where a banner config is looked for.
//
// A project keeps its banner.config file next to its tsconfig or in an ancestor
// directory. A build integration such as @ttsc/unplugin compiles through a
// generated tsconfig in the system temporary directory, so the launcher names
// the project in TTSC_PLUGIN_CONFIG_DIR and that directory replaces the
// tsconfig's for relative paths and for the upward search alike.
//
// 1. Resolve explicit config paths against cwd and relative tsconfig locations.
// 2. Discover a config in a parent and then a nearer one, and reject two in one directory.
// 3. Repeat both with the environment naming a project other than the tsconfig's directory.
//
// @evidence contracts/testing.md#behavioral-verification The base-directory, path and discovery helpers return the project's paths, the nearest config and an ambiguity error that names the files and the configFile remedy. With TTSC_PLUGIN_CONFIG_DIR set, a relative configFile and the search both answer in the named project although the wrapper directory holds a config too.
// @evidence contracts/testing.md#independent-expectations Literal fixture paths establish tsconfig-relative resolution and nearest-directory precedence. The seven accepted names follow the banner contract.
// @evidence contracts/testing.md#distinguishing-cases Relative and empty tsconfig, relative and absolute config path, ancestor and nearer candidate, ambiguity, no candidate, the seven suffixes and rejected TOML each change the answer. The wrapper's own config is a decoy that a search from the tsconfig would return. No located config is evaluated.
// @evidence contracts/testing.md#execution-ownership The helpers run in the Go test process through linkname adapters over ordinary path and stat fixtures. testing restores the environment, and no config, compiler or launcher is loaded.
func TestConfigPathDiscovery(t *testing.T) {
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", "")
  root := t.TempDir()
  project := filepath.Join(root, "packages", "demo")
  tsconfig := filepath.Join(project, "tsconfig.json")
  shared.WriteFile(t, tsconfig, "{}")
  shared.WriteFile(t, filepath.Join(root, "banner.config.js"), `export default { text: "root" };`)

  if got := bannerTsconfigBaseDir(root, "packages/demo/tsconfig.json"); got != project {
    t.Fatalf("relative tsconfig base mismatch: %q", got)
  }
  if got := bannerTsconfigBaseDir(root, ""); got != root {
    t.Fatalf("empty tsconfig base mismatch: %q", got)
  }
  if got := bannerResolveBannerConfigPath("banner.config.js", root, "packages/demo/tsconfig.json"); got != filepath.Join(project, "banner.config.js") {
    t.Fatalf("relative config path mismatch: %q", got)
  }
  absolute := filepath.Join(root, "absolute", "banner.config.js")
  if got := bannerResolveBannerConfigPath(absolute, root, "packages/demo/tsconfig.json"); got != absolute {
    t.Fatalf("absolute config path mismatch: %q", got)
  }

  location, _, err := bannerFindBannerConfigFile(root, "packages/demo/tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  if location != filepath.Join(root, "banner.config.js") {
    t.Fatalf("discovered parent config mismatch: %q", location)
  }
  shared.WriteFile(t, filepath.Join(project, "banner.config.cjs"), `module.exports = { text: "project" };`)
  location, _, err = bannerFindBannerConfigFile(root, "packages/demo/tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  if location != filepath.Join(project, "banner.config.cjs") {
    t.Fatalf("discovered project config mismatch: %q", location)
  }
  shared.WriteFile(t, filepath.Join(project, "banner.config.mjs"), `export default { text: "duplicate" };`)
  if _, _, err := bannerFindBannerConfigFile(root, "packages/demo/tsconfig.json"); err == nil ||
    !strings.Contains(err.Error(), "multiple banner config files") ||
    !strings.Contains(err.Error(), "configFile") {
    t.Fatalf("expected duplicate config error naming files and configFile, got %v", err)
  }
  if location, _, err := bannerFindBannerConfigFile(t.TempDir(), ""); err != nil || location != "" {
    t.Fatalf("missing config mismatch: location=%q err=%v", location, err)
  }

  for _, name := range []string{"banner.config.json", "banner.config.js", "banner.config.cjs", "banner.config.mjs", "banner.config.ts", "banner.config.cts", "banner.config.mts"} {
    if !bannerIsBannerConfigFileName(name) {
      t.Fatalf("expected %s to be accepted", name)
    }
  }
  if bannerIsBannerConfigFileName("banner.config.toml") {
    t.Fatal("unexpected toml config acceptance")
  }

  // The launcher names the project, and the tsconfig is a generated wrapper
  // with a config of its own beside it.
  named := t.TempDir()
  wrapper := t.TempDir()
  shared.WriteFile(t, filepath.Join(named, "banner.config.json"), `{"text":"project"}`)
  shared.WriteFile(t, filepath.Join(wrapper, "tsconfig.json"), "{}")
  shared.WriteFile(t, filepath.Join(wrapper, "banner.config.json"), `{"text":"decoy"}`)
  t.Setenv("TTSC_PLUGIN_CONFIG_DIR", named)
  want := filepath.Join(named, "banner.config.json")
  location, _, err = bannerFindBannerConfigFile(named, filepath.Join(wrapper, "tsconfig.json"))
  if err != nil {
    t.Fatal(err)
  }
  if location != want {
    t.Fatalf("discovery with a named project = %q, want %q", location, want)
  }
  if got := bannerResolveBannerConfigPath("banner.config.json", named, filepath.Join(wrapper, "tsconfig.json")); got != want {
    t.Fatalf("relative config path with a named project = %q, want %q", got, want)
  }
}
