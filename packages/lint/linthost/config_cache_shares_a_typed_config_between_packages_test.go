package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "testing"
)

// TestConfigCacheSharesATypedConfigBetweenPackages verifies which configs keep
// one evaluation for a whole workspace (samchon/ttsc#2644).
//
// The key of a typed config named the package that asked, so every package of a
// workspace evaluated the config they share. Node starts a script config in the
// directory of the check, so that one stays separate for each package.
//
//  1. Name executables that do not exist, so an evaluation fails at its start.
//  2. Keep one evaluation of each format for the first package.
//  3. Load it as the first and as the second package. Require the kept value, or
//     the failed start where the second package has to evaluate.
//
// @evidence contracts/testing.md#behavioral-verification The production loader selects the key by format and either returns the kept value or tries to start an evaluation.
// @evidence contracts/testing.md#independent-expectations Each format states whether its process can observe the package that asks, which decides the outcome.
// @evidence contracts/testing.md#distinguishing-cases All six executable extensions are asked by the package that evaluated them and by another one.
// @evidence contracts/testing.md#execution-ownership The missing executables keep the case from starting a process. The configs are temporary, and their entries are removed.
func TestConfigCacheSharesATypedConfigBetweenPackages(t *testing.T) {
  workspace := realProjectPath(t.TempDir())
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv("TTSC_NODE_BINARY", filepath.Join(workspace, "no-node"))
  t.Setenv("TTSC_TTSX_BINARY", filepath.Join(workspace, "no-ttsx"))
  first, second := filepath.Join(workspace, "first"), filepath.Join(workspace, "second")
  const text = "export default authored;\n"
  sum := sha256.Sum256([]byte(text))
  for extension, shared := range map[string]bool{
    ".ts": true, ".cts": true, ".mts": true,
    ".js": false, ".cjs": false, ".mjs": false,
  } {
    config := filepath.Join(workspace, "lint.config"+extension)
    writeFile(t, config, text)
    kind := "config-graph"
    if !shared {
      kind += "\x00" + first
    }
    key := configCacheKey(kind, config, []byte(text))
    configEvalCacheMu.Lock()
    configEvalCache[key] = cachedConfigEvaluation{
      Value:               map[string]any{"rules": map[string]any{"no-var": "error"}},
      DependenciesTracked: true,
      Dependencies: []configDependencyFingerprint{{
        Path:           config,
        Digest:         hex.EncodeToString(sum[:]),
        IdentityStable: true,
        Kind:           configDependencyFile,
        Realpath:       configDependencyRealpath(config),
        Scope:          configDependencyWatch,
      }},
    }
    configEvalCacheMu.Unlock()
    t.Cleanup(func() {
      configEvalCacheMu.Lock()
      delete(configEvalCache, key)
      configEvalCacheMu.Unlock()
    })
    for project, kept := range map[string]bool{first: true, second: shared} {
      evaluated, err := loadConfigFileEvaluationWithin(config, project)
      if (err == nil) != kept || kept && !isConfigObject(evaluated.value) {
        t.Errorf("%s from %s: value %v and error %v, want a kept value: %t", extension, filepath.Base(project), evaluated.value, err, kept)
      }
    }
    if err := os.Remove(config); err != nil {
      t.Fatal(err)
    }
  }
}
