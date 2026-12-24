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

// TestCheckObservationsHoldTheTargetsAPolyfillRuleRead verifies that a check
// names the files `unicorn/no-unnecessary-polyfills` took its targets from, and
// that only a query for a date withdraws the proof (#2981).
//
// Without the record, a stored passing build was reused after the targets moved.
//
//  1. Check a project twice, then again with another manifest.
//  2. Add a query that depends on the date. Require a check without a proof.
//  3. Turn the rule off, and require no record.
//  4. Resolve through a reader of its own, and require a record of each file
//     that could hold a configuration and does not exist.
//
// @evidence contracts/testing.md#behavioral-verification The production check writes the observation file a stored build is proved by.
// @evidence contracts/testing.md#independent-expectations Each hash is the SHA-256 of the authored manifest, computed here. The answer to `last 2 years` moves with the clock, and that to `chrome 80` does not.
// @evidence contracts/testing.md#distinguishing-cases An unchanged and a changed manifest, a query with and without a date, absent files, and the same project without the rule.
// @evidence contracts/testing.md#execution-ownership In-process checks of one temporary project; the observation files lie outside it.
func TestCheckObservationsHoldTheTargetsAPolyfillRuleRead(t *testing.T) {
  runBesideOthers(t)
  root := realProjectPath(t.TempDir())
  manifest := filepath.Join(root, "package.json")
  // Chrome 80 lacks the feature, so the import stays without a finding.
  source := "// @ts-ignore\nimport \"core-js/features/array/to-sorted\";\nexport {};\n"
  writeFile(t, filepath.Join(root, "main.ts"), source)
  writeFile(t, filepath.Join(root, "tsconfig.json"),
    `{"compilerOptions":{"skipDefaultLibCheck":true,"module":"ESNext","moduleResolution":"Bundler","noEmit":true},"files":["main.ts"]}`)
  output := filepath.Join(t.TempDir(), "check.json")
  check := func(step, rules string) (hashes map[string]*string, complete bool) {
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
    return envelope.HostInputHashes, envelope.ObservationsComplete == nil
  }

  const rules = `{"rules":{"unicorn/no-unnecessary-polyfills":"error"}}`
  for _, step := range []struct {
    name, manifest string
    complete       bool
  }{
    {"the first check", `{"browserslist":["chrome 80"]}`, true},
    {"an unchanged check", `{"browserslist":["chrome 80"]}`, true},
    {"a changed manifest", `{"browserslist":["chrome 81"]}`, true},
    {"a query for a date", `{"browserslist":["chrome 80","last 2 years"]}`, false},
  } {
    writeFile(t, manifest, step.manifest)
    sum := sha256.Sum256([]byte(step.manifest))
    hashes, complete := check(step.name, rules)
    if complete != step.complete {
      t.Errorf("%s: the check has a proof = %t, want %t", step.name, complete, step.complete)
    }
    if hash := hashes[manifest]; step.complete && (hash == nil || *hash != hex.EncodeToString(sum[:])) {
      t.Errorf("%s: the manifest is not recorded with its hash: %v", step.name, hashes)
    }
  }
  if hashes, complete := check("no rule that reads", `{"rules":{"no-var":"error"}}`); hashes[manifest] != nil || !complete {
    t.Errorf("without the rule the manifest is recorded as %v, and the check has a proof = %t", hashes[manifest], complete)
  }

  // The compiler looks for some of the same names, so only a reader of its own
  // tells whether the rule recorded them.
  writeFile(t, manifest, `{"browserslist":["chrome 80"]}`)
  reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
  ctx := &Context{
    File:             parseTSFile(t, filepath.ToSlash(filepath.Join(root, "main.ts")), source),
    CurrentDirectory: root,
    cycleMemo:        &cycleMemo{inputs: reader},
  }
  if _, ok := unicornNoUnnecessaryPolyfillsUnavailableSet(ctx, unicornNoUnnecessaryPolyfillsOptions{}); !ok || reader.clock || reader.incomplete {
    t.Errorf("the targets resolve = %t, the clock was asked = %t, a read failed = %t", ok, reader.clock, reader.incomplete)
  }
  for name, want := range map[string]string{
    "package.json": "file", "browserslist": "missing", ".browserslistrc": "missing", "browserslist-stats.json": "missing",
  } {
    path := filepath.Join(root, name)
    if proof, failure := reader.compiler.predicateProof(path); failure != "" || proof.Stat == nil || *proof.Stat != want {
      t.Errorf("%s has the record %+v (%s), want %s", path, proof, failure, want)
    }
  }
}
