package linthost

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestCheckObservationsHoldTheManifestAnAddonRuleRead verifies that a check names
// the package.json `storybook/no-uninstalled-addons` read.
//
// The compiler does not read the bytes of that manifest for the rule. Without the
// record, a stored passing build was reused after a dependency was removed
// (#2981).
//
//  1. Check a Storybook project twice, then again with one more dependency.
//  2. Name a manifest that does not exist, and require a record without a hash.
//  3. Turn the rule off, and require no record.
//  4. Search the nearest manifest, and require a record of the nearer folder
//     that has none.
//
// @evidence contracts/testing.md#behavioral-verification The production check writes the observation file a stored build is proved by.
// @evidence contracts/testing.md#independent-expectations Each hash is the SHA-256 of the authored manifest, computed here. A missing file has none.
// @evidence contracts/testing.md#distinguishing-cases An unchanged, a changed and a missing manifest, a nearer folder without one, and the same project without the rule.
// @evidence contracts/testing.md#execution-ownership In-process checks of one temporary project; the observation files lie outside it.
func TestCheckObservationsHoldTheManifestAnAddonRuleRead(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  manifest := filepath.Join(root, "package.json")
  source := "export default { addons: [\"@storybook/addon-links\"] };\n"
  writeFile(t, filepath.Join(root, ".storybook", "main.ts"), source)
  writeFile(t, filepath.Join(root, "tsconfig.json"),
    `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"ESNext","moduleResolution":"Bundler","noEmit":true},"files":[".storybook/main.ts"]}`)
  output := filepath.Join(t.TempDir(), "check.json")
  check := func(step, rules string) map[string]*string {
    t.Helper()
    writeFile(t, filepath.Join(root, "lint.config.json"), rules)
    var stdout, stderr bytes.Buffer
    if status := checkFixture([]string{"--cwd=" + root, "--tsconfig=tsconfig.json", "--plugins-json=" + lintManifest(t), "--check-observations-json=" + output}, &stdout, &stderr); status != 0 {
      t.Fatalf("%s: status %d: %s", step, status, &stderr)
    }
    body, err := os.ReadFile(output)
    if err != nil {
      t.Fatal(err)
    }
    var envelope struct {
      HostInputHashes      map[string]*string `json:"hostInputHashes"`
      ObservationsComplete *bool              `json:"observationsComplete"`
    }
    if err := json.Unmarshal(body, &envelope); err != nil {
      t.Fatal(err)
    }
    if envelope.ObservationsComplete != nil {
      t.Fatalf("%s: the check withdrew its proof", step)
    }
    return envelope.HostInputHashes
  }

  const nearest = `{"rules":{"storybook/no-uninstalled-addons":"error"}}`
  for _, step := range []struct{ name, manifest string }{
    {"the first check", `{"devDependencies":{"@storybook/addon-links":"1"}}`},
    {"an unchanged check", `{"devDependencies":{"@storybook/addon-links":"1"}}`},
    {"a changed manifest", `{"devDependencies":{"@storybook/addon-links":"1","added":"1"}}`},
  } {
    writeFile(t, manifest, step.manifest)
    sum := sha256.Sum256([]byte(step.manifest))
    hashes := check(step.name, nearest)
    if hash := hashes[manifest]; hash == nil || *hash != hex.EncodeToString(sum[:]) {
      t.Errorf("%s: the manifest is not recorded with its hash: %v", step.name, hashes)
    }
  }

  absent := filepath.Join(root, "absent.json")
  hashes := check("a missing manifest", `{"rules":{"storybook/no-uninstalled-addons":["error",{"packageJsonLocation":"absent.json"}]}}`)
  if hash, recorded := hashes[absent]; !recorded || hash != nil {
    t.Errorf("the missing manifest is recorded = %t as %v", recorded, hash)
  }
  if _, recorded := hashes[manifest]; recorded {
    t.Error("a manifest the rule did not read is recorded")
  }

  if _, recorded := check("no rule that reads", `{"rules":{"no-var":"error"}}`)[manifest]; recorded {
    t.Error("the manifest is recorded without a rule that reads it")
  }

  // The compiler looks for the same names, so only a reader of its own tells
  // whether the rule recorded the folders it passed.
  reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
  file := parseTSFile(t, filepath.Join(root, ".storybook", "main.ts"), source)
  if found := storybookFindPackageJSON(ruleInputs{reader: reader}, file); found != manifest {
    t.Errorf("the nearest manifest is %q, want %q", found, manifest)
  }
  for path, want := range map[string]string{manifest: "file", filepath.Join(root, ".storybook", "package.json"): "missing"} {
    if proof, failure := reader.compiler.predicateProof(path); failure != "" || proof.Stat == nil || *proof.Stat != want {
      t.Errorf("%s has the record %+v (%s), want %s", path, proof, failure, want)
    }
  }
}
