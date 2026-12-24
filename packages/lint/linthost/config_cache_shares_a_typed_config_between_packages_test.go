package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "os/exec"
  "path/filepath"
  "strings"
  "testing"
)

// TestConfigCacheSharesATypedConfigBetweenPackages verifies which configs keep
// one evaluation for a whole workspace (samchon/ttsc#2644).
//
// The key of a typed config named the package that asked, so every package of a
// workspace evaluated the config they share. Node starts a script config in the
// directory of the check, so that one stays separate for each package.
//
//  1. Use a config memory whose evaluations fail at their start.
//  2. Keep one evaluation of each format for the first package.
//  3. Load it as the first and as the second package. Require the kept value, or
//     the failed start where the second package has to evaluate.
//  4. Keep an evaluation that also read a module, and edit the module between two
//     packages of one check. The second takes the first one's answer, but not
//     after another evaluation ran, nor in the next check (samchon/ttsc#2857).
//
// @evidence contracts/testing.md#behavioral-verification The production loader selects the key by format and either returns the kept value or tries to start an evaluation.
// @evidence contracts/testing.md#independent-expectations Each format states whether its process can observe the package that asks, which decides the outcome.
// @evidence contracts/testing.md#distinguishing-cases All six executable extensions are asked by the package that evaluated them and by another one.
// @evidence contracts/testing.md#execution-ownership The memory of the test answers each start itself, so no process runs. The configs and the disk folder are temporary.
func TestConfigCacheSharesATypedConfigBetweenPackages(t *testing.T) {
  workspace := realProjectPath(t.TempDir())
  t.Setenv("TTSC_LINT_DISABLE_CONFIG_CACHE", "")
  t.Setenv("TTSC_NODE_BINARY", filepath.Join(workspace, "no-node"))
  t.Setenv("TTSC_TTSX_BINARY", filepath.Join(workspace, "no-ttsx"))
  started := errors.New("evaluation started")
  temporary := t.TempDir()
  evaluations := newConfigEvaluations(
    func() []string { return []string{temporary} },
    func(*exec.Cmd) error { return started },
  )
  first, second := filepath.Join(workspace, "first"), filepath.Join(workspace, "second")
  // An evaluation starts only for a package whose folder exists.
  for _, folder := range []string{first, second} {
    if err := os.Mkdir(folder, 0o755); err != nil {
      t.Fatal(err)
    }
  }
  const text = "export default authored;\n"
  // keep stores an evaluation of config that read files as they are now.
  keep := func(kind, config string, files ...string) {
    t.Helper()
    kept := cachedConfigEvaluation{
      Value:               map[string]any{"rules": map[string]any{"no-var": "error"}},
      DependenciesTracked: true,
    }
    for _, file := range files {
      body, err := os.ReadFile(file)
      if err != nil {
        t.Fatal(err)
      }
      sum := sha256.Sum256(body)
      kept.Dependencies = append(kept.Dependencies, configDependencyFingerprint{
        Path:           file,
        Digest:         hex.EncodeToString(sum[:]),
        IdentityStable: true,
        Kind:           configDependencyFile,
        Realpath:       configDependencyRealpath(file),
        Scope:          configDependencyWatch,
      })
    }
    evaluations.keep(kind+"\x00"+config, configCacheKey(kind, config, []byte(text)), kept)
  }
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
    keep(kind, config, config)
    for project, kept := range map[string]bool{first: true, second: shared} {
      evaluated, err := loadConfigFileEvaluationWithin(config, project, &configProofs{kept: evaluations})
      if (err == nil) != kept || !kept && !strings.Contains(err.Error(), started.Error()) || kept && !isConfigObject(evaluated.value) {
        t.Errorf("%s from %s: value %v and error %v, want a kept value: %t", extension, filepath.Base(project), evaluated.value, err, kept)
      }
    }
    if err := os.Remove(config); err != nil {
      t.Fatal(err)
    }
  }

  config, helper := filepath.Join(workspace, "lint.config.ts"), filepath.Join(workspace, "level.js")
  writeFile(t, config, text)
  writeFile(t, helper, "first")
  keep("config-graph", config, config, helper)
  // load answers as a package without a memo, which has to take the evaluation.
  load := func(project string, proofs *configProofs) (uint64, error) {
    _, generation, err := (&siblingLintState{}).loadSiblingRules(
      &PluginEntry{Name: "@ttsc/lint"}, filepath.Join(project, "tsconfig.json"), os.Stat, proofs,
    )
    return generation, err
  }
  check := &configProofs{kept: evaluations}
  if generation, err := load(first, check); err != nil || generation == 0 {
    t.Fatalf("the first package has generation %d and error %v", generation, err)
  }
  writeFile(t, helper, "second")
  if generation, err := load(second, check); err != nil || generation == 0 {
    t.Errorf("the second package of the check compared the inputs again: generation %d, %v", generation, err)
  }
  if _, err := load(second, &configProofs{kept: evaluations}); err == nil {
    t.Error("the next check took an evaluation of the module before its edit")
  }
  other := filepath.Join(workspace, "other.config.ts")
  writeFile(t, other, text)
  failure := errors.New("evaluated")
  if _, err := loadCachedConfigEvaluation(check, other, func(string) (evaluatedConfigFile, error) {
    return evaluatedConfigFile{}, failure
  }); !errors.Is(err, failure) {
    t.Fatalf("the other config answered %v", err)
  }
  if _, err := load(second, check); err == nil {
    t.Error("an answer from before an evaluation was taken after it")
  }
}
