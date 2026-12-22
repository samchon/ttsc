package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestWorkspacePackagesShareOneConfigProof verifies the packages of one check
// ask once whether their shared lint config is unchanged (samchon/ttsc#2845).
//
// Every package compared every input of the config again, and listed every
// directory its resolution touched. An answer that is kept too long is worse:
// it holds an edited config, or certifies a listing with names compared before
// it was read.
//
//  1. Load one config for two packages. Edit it between the two packages of the
//     next check: the second takes the first one's answer. Both load it again in
//     the check after that, and a check without a shared answer always asks.
//     Require the second package to look for a config in its own directory only
//     (samchon/ttsc#2854), and a config created there to be found next time.
//  2. Compare a directory, create a probed name and publish the directory in the
//     same check. Require it to lose its proof.
//  3. Publish the directory twice around an unprobed name. Require one listing.
//  4. Ask about inputs that cannot be read and were recorded without a digest.
//     Require that none of them stands.
//
// @evidence contracts/testing.md#behavioral-verification Loads through the memo each package of a resident workspace check owns, and publishes through the comparison its observations use.
// @evidence contracts/testing.md#independent-expectations An edit between two questions tells a shared answer from a second read. The load counts and the lost proof follow from the edits alone.
// @evidence contracts/testing.md#distinguishing-cases The same edit is unseen inside a check and seen by the next one. A probed name created after its comparison contrasts with an unprobed one.
// @evidence contracts/testing.md#execution-ownership JSON configs and a supplied dependency need no evaluation, so the case starts no process.
func TestWorkspacePackagesShareOneConfigProof(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  config := filepath.Join(root, "lint.config.json")
  writeFile(t, config, `{"rules":{"no-var":"error"}}`)
  packages := map[string]*siblingLintState{}
  for _, name := range []string{"alpha", "beta"} {
    writeFile(t, filepath.Join(root, name, "tsconfig.json"), "{}\n")
    packages[name] = &siblingLintState{}
  }
  candidates := 0
  stat := func(location string) (os.FileInfo, error) {
    candidates++
    return os.Stat(location)
  }
  load := func(name string, proofs *configProofs) int {
    t.Helper()
    state := packages[name]
    before := state.rules.loads
    candidates = 0
    if _, generation, err := state.loadSiblingRules(
      &PluginEntry{Name: "@ttsc/lint"}, filepath.Join(root, name, "tsconfig.json"), stat, proofs,
    ); err != nil || generation == 0 {
      t.Fatalf("%s: generation %d, %v", name, generation, err)
    }
    return state.rules.loads - before
  }
  first := &configProofs{}
  if alpha, beta := load("alpha", first), load("beta", first); alpha != 1 || beta != 1 {
    t.Fatalf("the first check loaded %d and %d times", alpha, beta)
  }
  second := &configProofs{}
  if loads := load("alpha", second); loads != 0 || candidates != 2*len(lintConfigFileNames) {
    t.Fatalf("an unchanged config was loaded %d times after %d candidates", loads, candidates)
  }
  writeFile(t, config, `{"rules":{"no-var":"off"}}`)
  if loads := load("beta", second); loads != 0 {
    t.Error("the second package read the config again")
  }
  if candidates != len(lintConfigFileNames) {
    t.Errorf("the second package asked for %d candidates, want those of its own directory", candidates)
  }
  if loads := load("beta", nil); loads != 1 {
    t.Errorf("a question outside the check was answered from it: %d loads", loads)
  }
  third := &configProofs{}
  if alpha, beta := load("alpha", third), load("beta", third); alpha != 1 || beta != 0 {
    t.Errorf("the check after the edit loaded %d and %d times, want 1 and 0", alpha, beta)
  }
  writeFile(t, filepath.Join(root, "beta", "lint.config.json"), `{"rules":{}}`)
  fourth := &configProofs{}
  if alpha, beta := load("alpha", fourth), load("beta", fourth); alpha != 0 || beta != 1 {
    t.Errorf("a config nearer to one package loaded %d and %d times, want 0 and 1", alpha, beta)
  }

  probed := filepath.Join(root, "alpha", "level.js")
  directory := configDependencyFingerprint{
    Path:           filepath.Dir(probed),
    Kind:           configDependencyDir,
    Entries:        map[string]string{filepath.Base(probed): configEntryDigest(probed)},
    IdentityStable: true,
    Realpath:       configDependencyRealpath(filepath.Dir(probed)),
    Scope:          configDependencyWatch,
  }
  digest, err := configDependencyDigest(directory)
  if err != nil {
    t.Fatal(err)
  }
  directory.Digest = digest
  dependencies := []configDependencyFingerprint{directory}

  moved := &configProofs{}
  if !moved.current(dependencies) {
    t.Fatal("the directory does not stand by its own record")
  }
  writeFile(t, probed, "")
  if published := moved.directories(dependencies)[0]; published.IdentityStable {
    t.Error("a listing was certified with names compared before it was read")
  }
  if err := os.Remove(probed); err != nil {
    t.Fatal(err)
  }

  listed := &configProofs{}
  writeFile(t, filepath.Join(root, "alpha", "first.log"), "")
  before := listed.directories(dependencies)[0]
  writeFile(t, filepath.Join(root, "alpha", "second.log"), "")
  if after := listed.directories(dependencies)[0]; !before.IdentityStable || before.Digest == digest || after.Digest != before.Digest {
    t.Errorf("one check listed the directory twice: %+v, then %+v", before, after)
  }
  if later := (&configProofs{}).directories(dependencies)[0]; later.Digest == before.Digest {
    t.Error("the next check took the listing of the last one")
  }

  // The names of a directory that is gone are as missing as they were in it.
  gone := filepath.Join(root, "gone")
  vanished := configDependencyFingerprint{
    Path:           gone,
    Kind:           configDependencyDir,
    Entries:        map[string]string{"level.js": configEntryDigest(filepath.Join(gone, "level.js"))},
    IdentityStable: true,
  }
  unread := configDependencyFingerprint{Path: gone, Kind: configDependencyFile, IdentityStable: true}
  if listed.directories([]configDependencyFingerprint{vanished})[0].IdentityStable {
    t.Error("a directory without a listing kept its proof")
  }
  for name, dependency := range map[string]configDependencyFingerprint{"directory": vanished, "file": unread} {
    if listed.current([]configDependencyFingerprint{dependency}) {
      t.Errorf("a %s that nobody could read stands by its empty record", name)
    }
  }
}
