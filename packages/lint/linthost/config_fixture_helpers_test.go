// Shared config fixture operations used by the portable config and compiler
// resolution units and their Windows-only link variants. No corpus or witness
// dependency is needed here.
package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "os/exec"
  "path/filepath"
  "runtime"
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
// `go test` exports TTSC_TSGO_BINARY and TTSC_TTSX_BINARY into
// the `go test` child, which is exactly what hid the config evaluator resolving
// both tools from the environment alone. A case that means to exercise the
// project-anchored resolution has to shed them first, or it proves only that
// the runner set them.
func shedConfigToolEnvironment(t *testing.T) {
  t.Helper()
  t.Setenv("TTSC_TSGO_BINARY", "")
  t.Setenv("TTSC_TTSX_BINARY", "")
}

// seedProjectTypeScript materializes the `typescript` install a project-anchored
// compiler resolution walks to, under `root`'s node_modules, and returns the
// platform executable path it should produce.
//
// The layout mirrors an npm install: the `typescript` manifest, and the
// `@typescript/typescript-<platform>-<arch>` platform package beside it holding
// `lib/tsc` (`lib/tsc.exe` on Windows). The platform name comes from
// nodePlatformPair so the fixture tracks the host it runs on;
// TestNodePlatformPairMatchesTheNpmPlatformVocabulary pins that mapping
// independently, so a wrong mapping fails there rather than passing here.
func seedProjectTypeScript(t *testing.T, root string) string {
  t.Helper()
  platform, arch := nodePlatformPair()
  modules := filepath.Join(root, "node_modules")
  writeFile(t, filepath.Join(modules, "typescript", "package.json"), `{"name":"typescript"}`)
  name := "tsc"
  if runtime.GOOS == "windows" {
    name = "tsc.exe"
  }
  binary := filepath.Join(
    modules,
    "@typescript",
    "typescript-"+platform+"-"+arch,
    "lib",
    name,
  )
  writeFile(t, filepath.Join(filepath.Dir(filepath.Dir(binary)), "package.json"), `{"name":"platform"}`)
  writeFile(t, binary, "")
  return binary
}
