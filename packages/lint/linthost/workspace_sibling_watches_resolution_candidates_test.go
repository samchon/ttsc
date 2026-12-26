//go:build !js || !wasm

package linthost

import (
  "maps"
  "os"
  "path/filepath"
  "testing"
)

// TestWorkspaceSiblingWatchesResolutionCandidates verifies that a competing
// module can wake the watch even before it has supplied a file.
//
//  1. Record a directory module, its absent competitor and an alias.
//  2. Require the watch to receive just the names the resolver used.
//  3. Install the competitor and redirect the alias before registration.
//     Require the original missing answer and a rejected link observation.
//
// @evidence contracts/testing.md#behavioral-verification The sibling publisher consumes the same entry proofs the resident cache validates.
// @evidence contracts/testing.md#independent-expectations A CommonJS file wins over a directory of the same stem. The authored paths determine which names exist and where the alias leads.
// @evidence contracts/testing.md#distinguishing-cases Individual and grouped entries include missing, regular and linked names. A content read outranks an entry, and unrelated and cache-only names stay private.
// @evidence contracts/testing.md#execution-ownership This Go unit uses the lint host and a temporary tree, without evaluating JavaScript or launching a watcher.
func TestWorkspaceSiblingWatchesResolutionCandidates(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  at := func(name string) string { return filepath.Join(root, name) }
  writeFile(t, at("helper/index.js"), "")
  writeFile(t, at("other/index.js"), "")
  writeFile(t, at("config.cjs"), "require('./helper')")
  writeFile(t, at("unrelated.txt"), "")
  linkWorkspaceDirectory(t, at("alias"), at("helper"))
  defer os.Remove(at("alias"))
  proof := func(location, kind string) configDependencyFingerprint {
    t.Helper()
    dep := configDependencyFingerprint{
      Path: location, Kind: kind, Scope: configDependencyWatch,
      IdentityStable: true, Realpath: configDependencyRealpath(location),
    }
    var err error
    dep.Digest, err = configDependencyDigest(dep)
    if err != nil {
      t.Fatal(err)
    }
    return dep
  }
  folder := proof(root, configDependencyDir)
  folder.Entries = map[string]string{}
  for _, name := range []string{"config.cjs", "helper.js", "helper", "alias"} {
    folder.Entries[name] = configEntryDigest(at(name))
  }
  config := proof(at("config.cjs"), configDependencyFile)
  private := proof(at("private"), configDependencyEntry)
  private.Scope = configDependencyCache
  resolver := configStateResolver{dependencies: []configDependencyFingerprint{
    config, folder, private, proof(at("another.js"), configDependencyEntry),
  }}
  if !configDependencyDigestsAreCurrent(resolver.dependencies) {
    t.Fatal("new resolution proofs are stale")
  }
  watch := func() map[string]string {
    consulted := newConsultedWorkspaceInputs(nil)
    recordRuleConfigWorkspaceInputs(consulted, resolver)
    return consulted.snapshot()
  }
  want := map[string]string{
    at("config.cjs"): "sha256:" + config.Digest,
    at("helper.js"):  "missing",
    at("helper"):     "directory",
    at("alias"):      "realpath:" + at("helper"),
    at("another.js"): "missing",
  }
  if got := watch(); !maps.Equal(got, want) {
    t.Errorf("sibling resolution inputs = %v, want %v", got, want)
  }
  writeFile(t, at("helper.js"), "")
  if configDependencyDigestsAreCurrent(resolver.dependencies) {
    t.Error("a new file did not supersede the directory")
  }
  if err := os.Remove(at("alias")); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, at("alias"), at("other"))
  want[at("alias")] = "unavailable"
  if got := watch(); !maps.Equal(got, want) {
    t.Errorf("resolution after the move = %v, want %v", got, want)
  }
}
