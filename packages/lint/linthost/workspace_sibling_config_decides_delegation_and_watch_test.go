//go:build !js || !wasm

package linthost

import (
  "maps"
  "os"
  "path/filepath"
  "strings"
  "testing"
)

// TestWorkspaceSiblingConfigDecidesDelegationAndWatch verifies when a sibling
// needs another lint binary, and which of its config's inputs a watch observes.
//
//  1. Ask for one unknown rule at a time beside a plugin the config declares.
//  2. Fingerprint missing, directory and regular file candidates.
//  3. Replace one directory with a file before publishing the watch inputs.
//
// @evidence contracts/testing.md#behavioral-verification Both decisions run over the metadata a config load leaves.
// @evidence contracts/testing.md#independent-expectations Only a rule of a declared plugin can be missing from the binary. The authored tree supplies the path kinds. A tagged digest cannot certify raw bytes.
// @evidence contracts/testing.md#distinguishing-cases A typo, a longer namespace and a listed bare name separate a missing plugin from a mistake. Stable, replaced and unproved inputs differ from cache-only dependencies.
// @evidence contracts/testing.md#execution-ownership The metadata and temporary paths belong to the in-process lint host unit.
func TestWorkspaceSiblingConfigDecidesDelegationAndWatch(t *testing.T) {
  declared := &ConfigStore{
    pluginNamespaces: map[string]struct{}{"custom": {}},
    pluginRules:      map[string]struct{}{"no-foo": {}, "custom/no-foo": {}},
  }
  for name, want := range map[string]bool{
    "no-varr": false, "customs/no-foo": false, "no-bar": false,
    "custom/no-foo": true, "custom/no-bar": true, "no-foo": true,
  } {
    if got := missingCompiledContributor(declared, &Engine{unknown: []string{name}}); got != want {
      t.Errorf("the unknown rule %s delegates = %t, want %t", name, got, want)
    }
    if missingCompiledContributor(&ConfigStore{}, &Engine{unknown: []string{name}}) {
      t.Errorf("the unknown rule %s delegates without a declared plugin", name)
    }
  }
  if missingCompiledContributor(declared, &Engine{}) {
    t.Error("a config whose rules are all known delegates")
  }

  root := realProjectPath(t.TempDir())
  digest := strings.Repeat("a", 64)
  at := func(name string) string { return filepath.Join(root, name) }
  for _, name := range []string{"folder", "replaced"} {
    if err := os.Mkdir(at(name), 0o755); err != nil {
      t.Fatal(err)
    }
  }
  writeFile(t, at("optional"), "{}")
  optional := func(name string) configDependencyFingerprint {
    t.Helper()
    dep := configDependencyFingerprint{
      Path: at(name), Kind: configDependencyOptionalFile, Scope: configDependencyWatch,
      IdentityStable: true, Realpath: configDependencyRealpath(at(name)),
    }
    var err error
    dep.Digest, err = configDependencyDigest(dep)
    if err != nil {
      t.Fatal(err)
    }
    return dep
  }
  replaced := optional("replaced")
  if err := os.Remove(at("replaced")); err != nil {
    t.Fatal(err)
  }
  writeFile(t, at("replaced"), "{}")
  dependencies := []configDependencyFingerprint{
    {Path: at("file"), Kind: configDependencyFile, Digest: digest, Scope: configDependencyWatch},
    optional("optional"), optional("absent"), optional("folder"), replaced,
    {Path: at("listing"), Kind: configDependencyDir, Digest: digest, Scope: configDependencyWatch},
    {Path: at("unproven"), Kind: configDependencyFile, Scope: configDependencyWatch},
    {Path: at("installed"), Kind: configDependencyFile, Digest: digest, Scope: configDependencyCache},
  }
  consulted := newConsultedWorkspaceInputs(nil)
  recordRuleConfigWorkspaceInputs(consulted, configStateResolver{dependencies: dependencies})
  want := map[string]string{
    at("file"):     "sha256:" + digest,
    at("optional"): "unavailable",
    at("absent"):   "missing",
    at("folder"):   "directory",
    at("replaced"): "unavailable",
    at("unproven"): "unavailable",
  }
  if got := consulted.snapshot(); !maps.Equal(got, want) {
    t.Errorf("sibling config watch observations = %v, want %v", got, want)
  }
}
