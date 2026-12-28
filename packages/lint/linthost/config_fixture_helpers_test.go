// Shared fixtures of the config units. They need no corpus and no witness.
package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "os/exec"
  "path/filepath"
  "testing"
)

// writeFile materializes a config fixture file for discovery and loader tests.
//
// 1. Create the parent directory to model nested project layouts.
// 2. Write the exact config text used by the scenario.
func writeFile(t *testing.T, location, text string) {
  t.Helper()
  if err := os.MkdirAll(filepath.Dir(location), 0o755); err != nil {
    t.Fatalf("MkdirAll: %v", err)
  }
  if err := os.WriteFile(location, []byte(text), 0o644); err != nil {
    t.Fatalf("WriteFile: %v", err)
  }
}

// configEvaluationsIn returns an empty config memory whose disk cache lies below
// temporary. Two of them over one folder stand for two processes. An evaluation
// that would start a process fails.
func configEvaluationsIn(temporary string) *configEvaluations {
  return newConfigEvaluations(
    func() []string { return []string{temporary} },
    func(command *exec.Cmd) error { return errors.New("a test started " + command.Path) },
  )
}

// loadCachedConfigValue loads location through kept with an evaluator whose only
// input is the config itself.
func loadCachedConfigValue(kept *configEvaluations, location string, eval func(string) (any, error)) (any, error) {
  evaluated, err := loadCachedConfigEvaluation(&configProofs{kept: kept}, location, func(location string) (evaluatedConfigFile, error) {
    value, err := eval(location)
    if err != nil {
      return evaluatedConfigFile{}, err
    }
    body, err := os.ReadFile(location)
    digest := sha256.Sum256(body)
    return evaluatedConfigFile{value: value, dependencyDigests: []configDependencyFingerprint{{
      Path: location, Digest: hex.EncodeToString(digest[:]), IdentityStable: true,
      Kind: configDependencyFile, Realpath: configDependencyRealpath(location), Scope: configDependencyWatch,
    }}}, err
  })
  return evaluated.value, err
}

// shedConfigToolEnvironment removes the compiler and launcher variables from
// the test's environment for the duration of one case.
//
// A test run below ttsx inherits both. A case that means the installation of the
// project has to shed them first, or it proves only that the parent set them.
func shedConfigToolEnvironment(t *testing.T) {
  t.Helper()
  t.Setenv("TTSC_TSGO_BINARY", "")
  t.Setenv("TTSC_TTSX_BINARY", "")
}
