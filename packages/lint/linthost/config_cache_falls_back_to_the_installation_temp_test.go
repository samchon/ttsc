package linthost

import (
  "os"
  "os/exec"
  "path/filepath"
  "runtime"
  "testing"
)

// TestConfigCacheFallsBackToTheInstallationTemp verifies that the
// evaluated-config cache keeps working when no system temporary directory
// qualifies.
//
// Every candidate inside a project turned the cache off, so each lint run
// evaluated a TypeScript config again. The cache now uses the installation's
// node_modules/.cache/ttsc/temp, the directory the JS factory's selector also
// ends with.
//
//  1. Refuse a candidate inside the project and select
//     node_modules/.cache/ttsc/temp/ttsc-lint-config-cache.
//  2. Refuse a linked node_modules/.cache without writing through it.
//  3. On Windows, where the platform candidate follows USERPROFILE, refuse every
//     system candidate, then write the cache on a first load and reuse it from
//     disk on a second load after the process memo is cleared.
//
// @evidence contracts/testing.md#behavioral-verification Calls configCacheDirAmong on authored candidates and, on Windows, loadCachedConfigFile with a counting evaluator, asserting the selected directory, the written entry and the evaluator's call count.
// @evidence contracts/testing.md#independent-expectations The documented node_modules/.cache/ttsc/temp/ttsc-lint-config-cache layout and the evaluator's own call count define every expectation.
// @evidence contracts/testing.md#distinguishing-cases A refused candidate inside the project falls back, a linked cache refuses, and a cleared process memo still reuses the disk entry. A qualified system temporary directory is owned by TestConfigCacheDirIgnoresAnUnmarkedInvocationDirectory.
// @evidence contracts/testing.md#execution-ownership This Go unit runs in-process on its own tree. It redirects TEMP, TMP, TMPDIR and USERPROFILE through t.Setenv, and on Windows cmd mklink /J only creates a junction fixture.
func TestConfigCacheFallsBackToTheInstallationTemp(t *testing.T) {
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  project := filepath.Join(root, "project")
  modules := filepath.Join(project, "node_modules")
  inside := filepath.Join(project, "tmp")
  for _, directory := range []string{modules, inside} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  if err := os.WriteFile(filepath.Join(project, "tsconfig.json"), []byte("{}\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  config := filepath.Join(project, "lint.config.ts")
  if err := os.WriteFile(config, []byte("// v1\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  want := filepath.Join(modules, ".cache", "ttsc", "temp", "ttsc-lint-config-cache")
  if got := configCacheDirAmong(config, root, []string{inside}); got != want {
    t.Fatalf("refused candidates selected %q, want %q", got, want)
  }

  linked := filepath.Join(root, "linked")
  source := filepath.Join(root, "source")
  for _, directory := range []string{filepath.Join(linked, "node_modules"), filepath.Join(linked, "tmp"), source} {
    if err := os.MkdirAll(directory, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  link := filepath.Join(linked, "node_modules", ".cache")
  if runtime.GOOS == "windows" {
    if out, err := exec.Command("cmd", "/c", "mklink", "/J", link, source).CombinedOutput(); err != nil {
      t.Fatalf("mklink /J failed: %v: %s", err, out)
    }
    t.Cleanup(func() { _ = os.Remove(link) })
  } else if err := os.Symlink(source, link); err != nil {
    t.Fatal(err)
  }
  if got := configCacheDirAmong(filepath.Join(linked, "lint.config.ts"), root, []string{filepath.Join(linked, "tmp")}); got != "" {
    t.Fatalf("linked .cache selected %q", got)
  }
  if entries, err := os.ReadDir(source); err != nil || len(entries) != 0 {
    t.Fatalf("linked .cache target was written: %v %v", entries, err)
  }

  if runtime.GOOS != "windows" {
    return
  }
  home := filepath.Join(root, "home")
  if err := os.MkdirAll(filepath.Join(home, "AppData", "Local", "Temp"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(home, "package.json"), []byte("{}\n"), 0o644); err != nil {
    t.Fatal(err)
  }
  t.Setenv("USERPROFILE", home)
  for _, name := range []string{"TEMP", "TMP", "TMPDIR"} {
    t.Setenv(name, inside)
  }
  t.Chdir(project)
  if got := configCacheDir(config); got != want {
    t.Fatalf("configCacheDir selected %q, want %q", got, want)
  }
  calls := 0
  eval := func(string) (any, error) {
    calls++
    return map[string]any{"generation": float64(calls)}, nil
  }
  if _, err := loadCachedConfigFile(config, eval); err != nil {
    t.Fatalf("first load: %v", err)
  }
  if entries, err := os.ReadDir(want); err != nil || len(entries) == 0 {
    t.Fatalf("cache entry was not written: %v %v", entries, err)
  }
  configEvalCacheMu.Lock()
  configEvalCache = map[string]cachedConfigEvaluation{}
  configEvalCacheMu.Unlock()
  second, err := loadCachedConfigFile(config, eval)
  if err != nil {
    t.Fatalf("second load: %v", err)
  }
  if calls != 1 || configCacheGeneration(second) != 1 {
    t.Fatalf("disk cache was not reused: calls %d, generation %v", calls, configCacheGeneration(second))
  }
}
