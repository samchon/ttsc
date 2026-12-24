//go:build !js || !wasm

package linthost

import (
  "crypto/sha256"
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestWorkspaceConfigRecordsConsumedAlias verifies that a config digest
// remains attached to the physical file the loader actually read.
//
//  1. Prepare a sibling's dependency proof, then move its alias.
//  2. Publish the proof and check both spellings of the consumed file.
//  3. Require the next validation to reject the old target.
//
// @evidence contracts/testing.md#behavioral-verification Runs workspace observation and resident validation over a real directory link or junction.
// @evidence contracts/testing.md#independent-expectations Only the first location supplied the bytes. A second file with identical bytes cannot inherit that observation.
// @evidence contracts/testing.md#distinguishing-cases Both lexical and physical names are observed. The new target differs only in identity.
// @evidence contracts/testing.md#execution-ownership The lint host owns the dependency proof and temporary filesystem. No compiler or subprocess is needed for config evaluation.
func TestWorkspaceConfigRecordsConsumedAlias(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  before, after := filepath.Join(root, "before"), filepath.Join(root, "after")
  alias := filepath.Join(root, "alias")
  const config = "lint.config.json"
  for _, dir := range []string{before, after} {
    writeFile(t, filepath.Join(dir, config), "{}")
  }
  linkWorkspaceDirectory(t, alias, before)
  defer os.Remove(alias)
  name := filepath.Join(alias, config)
  digest := fmt.Sprintf("%x", sha256.Sum256([]byte("{}")))
  dep := configDependencyFingerprint{
    Path: name, Kind: configDependencyFile, Digest: digest,
    IdentityStable: true, Realpath: configDependencyRealpath(name),
  }
  store := &ConfigStore{cache: residentRuleConfigState{dependencies: []configDependencyFingerprint{dep}}}
  if err := os.Remove(alias); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, alias, after)
  consulted := newConsultedWorkspaceInputs(nil)
  recordRuleConfigWorkspaceInputs(consulted, store)
  got := consulted.snapshot()
  if got[name] != "sha256:"+digest || got[filepath.Join(before, config)] != got[name] || got[filepath.Join(after, config)] != "" {
    t.Fatalf("wrong config witnesses: %v", got)
  }
  if configDependencyDigestsAreCurrent(store.cache.dependencies) {
    t.Fatal("a new validation accepted the redirected dependency")
  }
}
