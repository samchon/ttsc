package driver

import (
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestValidatePluginEntryKeysRejectsDeterministically verifies that tsconfig
// plugin-entry key validation accepts allowed keys and reports the
// lexicographically smallest unsupported key regardless of map iteration order.
//
//  1. Pass nil, empty, and all-allowed maps and require nil errors.
//  2. Pass a map containing multiple unsupported keys repeatedly and require
//     the lexicographically smallest key every time, with and without guidance.
//
// @evidence contracts/testing.md#behavioral-verification Exercises ValidatePluginEntryKeys directly on real Go maps with multiple unknown keys.
// @evidence contracts/testing.md#independent-expectations Expected error strings follow the deterministic smallest-key contract and explicit pluginName/guidance inputs rather than map order.
// @evidence contracts/testing.md#distinguishing-cases Covers valid entries, single and multiple unsupported keys across repeated runs, and empty versus populated guidance.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test in package driver with no filesystem or subprocess I/O.
func TestValidatePluginEntryKeysRejectsDeterministically(t *testing.T) {
  allowed := []string{"enabled", "name", "stage", "transform", "configFile"}
  if err := ValidatePluginEntryKeys("@ttsc/example", nil, allowed, "use configFile"); err != nil {
    t.Fatalf("nil config returned error: %v", err)
  }
  if err := ValidatePluginEntryKeys("@ttsc/example", map[string]any{
    "enabled":    true,
    "transform":  "@ttsc/example",
    "configFile": "./example.config.json",
  }, allowed, "use configFile"); err != nil {
    t.Fatalf("allowed config returned error: %v", err)
  }

  bad := map[string]any{
    "transform": "@ttsc/example",
    "zebra":     1,
    "alpha":     2,
    "middle":    3,
  }
  const wantWithGuidance = `@ttsc/example: tsconfig plugin entry contains unsupported key "alpha"; use configFile`
  const wantNoGuidance = `@ttsc/example: tsconfig plugin entry contains unsupported key "alpha"`
  for range 32 {
    err := ValidatePluginEntryKeys("@ttsc/example", bad, allowed, "use configFile")
    if err == nil || err.Error() != wantWithGuidance {
      t.Fatalf("got %v, want %q", err, wantWithGuidance)
    }
    err = ValidatePluginEntryKeys("@ttsc/example", bad, allowed, "")
    if err == nil || err.Error() != wantNoGuidance {
      t.Fatalf("got %v, want %q", err, wantNoGuidance)
    }
  }
}

// TestDiscoverSingleConfigFileHandlesMatchAmbiguityAndMiss verifies single
// match, ambiguity error formatting with preserved rejected probes, and miss
// behavior when walking upward through a temporary directory tree.
//
//  1. Search an empty nested tree and require an empty match plus rejected probes.
//  2. Place one config in an ancestor and a directory wearing another candidate
//     name in the child, and require the ancestor match plus directory/missing probes.
//  3. Place two configs in the same directory and require an ambiguity error in
//     caller-name order plus probes for the non-matching names.
//
// @evidence contracts/testing.md#behavioral-verification Exercises DiscoverSingleConfigFile on real temporary directory trees with files and directory collisions.
// @evidence contracts/testing.md#independent-expectations Expected match paths, error wording, name ordering and rejected candidate flags come directly from the upward-walk contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes complete miss, ancestor match with child directory collision, and same-directory ambiguity with and without a kind label.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test over t.TempDir with no subprocesses or network calls.
func TestDiscoverSingleConfigFileHandlesMatchAmbiguityAndMiss(t *testing.T) {
  names := []string{"demo.config.json", "demo.config.js", "demo.config.ts"}

  t.Run("miss", func(t *testing.T) {
    root := t.TempDir()
    match, probed, err := DiscoverSingleConfigFile("@ttsc/demo", "demo", root, names)
    if err != nil {
      t.Fatalf("unexpected error on miss: %v", err)
    }
    if match != "" {
      t.Fatalf("got match %q on empty tree", match)
    }
    if len(probed) < len(names) {
      t.Fatalf("expected at least %d probed candidates, got %d", len(names), len(probed))
    }
  })

  t.Run("single match with directory collision in child", func(t *testing.T) {
    root := t.TempDir()
    child := filepath.Join(root, "pkg")
    if err := os.MkdirAll(filepath.Join(child, "demo.config.json"), 0o755); err != nil {
      t.Fatal(err)
    }
    want := filepath.Join(root, "demo.config.js")
    if err := os.WriteFile(want, []byte("module.exports = {}\n"), 0o644); err != nil {
      t.Fatal(err)
    }
    match, probed, err := DiscoverSingleConfigFile("@ttsc/demo", "demo", child, names)
    if err != nil {
      t.Fatalf("unexpected error: %v", err)
    }
    if match != want {
      t.Fatalf("got %q, want %q", match, want)
    }
    sawDir := false
    for _, candidate := range probed {
      if candidate.Path == filepath.Join(child, "demo.config.json") && candidate.Directory {
        sawDir = true
      }
    }
    if !sawDir {
      t.Fatalf("expected child directory candidate to be recorded as Directory=true in %+v", probed)
    }
  })

  t.Run("ambiguous with and without kind", func(t *testing.T) {
    root := t.TempDir()
    if err := os.WriteFile(filepath.Join(root, "demo.config.json"), []byte("{}\n"), 0o644); err != nil {
      t.Fatal(err)
    }
    if err := os.WriteFile(filepath.Join(root, "demo.config.ts"), []byte("export default {};\n"), 0o644); err != nil {
      t.Fatal(err)
    }
    match, probed, err := DiscoverSingleConfigFile("@ttsc/demo", "demo", root, names)
    if match != "" {
      t.Fatalf("expected empty match on ambiguity, got %q", match)
    }
    wantErr := `@ttsc/demo: multiple demo config files found in ` + root + ` (demo.config.json, demo.config.ts); set "configFile" explicitly in the tsconfig plugin entry`
    if err == nil || err.Error() != wantErr {
      t.Fatalf("got err %v, want %q", err, wantErr)
    }
    if len(probed) != 1 || probed[0].Path != filepath.Join(root, "demo.config.js") {
      t.Fatalf("expected single rejected candidate for demo.config.js, got %+v", probed)
    }

    _, _, unlabeledErr := DiscoverSingleConfigFile("@ttsc/demo", "", root, names)
    if unlabeledErr == nil || !strings.Contains(unlabeledErr.Error(), "multiple config files found in "+root) {
      t.Fatalf("unexpected unlabeled ambiguity error: %v", unlabeledErr)
    }
  })
}

// TestResolvePluginConfigPathRespectsAbsoluteAndAnchorPrecedence verifies
// absolute pass-through and relative resolution against PluginConfigDirEnv,
// tsconfig directory, and cwd.
//
//  1. Pass an absolute config path and require it unchanged.
//  2. Resolve a relative path with tsconfigPath, with cwd alone, and with
//     TTSC_PLUGIN_CONFIG_DIR overriding both.
//
// @evidence contracts/testing.md#behavioral-verification Calls ResolvePluginConfigPath across absolute and relative inputs with real environment overrides via t.Setenv.
// @evidence contracts/testing.md#independent-expectations Expected paths are computed directly from filepath.Join of the documented anchor hierarchy.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes absolute pass-through, cwd fallback, tsconfig directory anchor, and PluginConfigDirEnv override.
// @evidence contracts/testing.md#execution-ownership Direct in-process Go unit test in package driver using t.TempDir and t.Setenv.
func TestResolvePluginConfigPathRespectsAbsoluteAndAnchorPrecedence(t *testing.T) {
  root := t.TempDir()
  t.Setenv(PluginConfigDirEnv, "")

  absConfig := filepath.Join(root, "custom", "plugin.config.json")
  if got := ResolvePluginConfigPath(absConfig, root, filepath.Join(root, "app", "tsconfig.json")); got != absConfig {
    t.Fatalf("absolute path changed: got %q, want %q", got, absConfig)
  }

  cwd := filepath.Join(root, "cwd")
  tsconfig := filepath.Join(root, "pkg", "tsconfig.json")
  if got, want := ResolvePluginConfigPath("cfg.json", cwd, ""), filepath.Join(cwd, "cfg.json"); got != want {
    t.Fatalf("cwd anchor: got %q, want %q", got, want)
  }
  if got, want := ResolvePluginConfigPath("cfg.json", cwd, tsconfig), filepath.Join(root, "pkg", "cfg.json"); got != want {
    t.Fatalf("tsconfig anchor: got %q, want %q", got, want)
  }

  envAnchor := filepath.Join(root, "env-anchor")
  t.Setenv(PluginConfigDirEnv, envAnchor)
  if got, want := ResolvePluginConfigPath("cfg.json", cwd, tsconfig), filepath.Join(envAnchor, "cfg.json"); got != want {
    t.Fatalf("env anchor: got %q, want %q", got, want)
  }
}
