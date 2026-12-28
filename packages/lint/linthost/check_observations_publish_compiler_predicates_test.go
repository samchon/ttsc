package linthost

import (
  "bytes"
  "crypto/sha256"
  "encoding/hex"
  "encoding/json"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// TestCheckObservationsPublishCompilerPredicates Verifies a failed lint check
// publishes the compiler's complete predicate population, because a stored
// check failure is proved again from those predicates alone.
//
//  1. Run the standalone check over a project with a type error and an import.
//  2. Decode the private observation result the host published.
//  3. Compare the reported source reads with independently hashed bytes.
//
// @evidence contracts/testing.md#behavioral-verification RunCheckWithIO is the production check entry; the published private result is the artifact the ttsc runtime store reads.
// @evidence contracts/testing.md#independent-expectations The expected digests are SHA-256 values of the authored source bytes, and the expected keys are the absolute paths of the authored files.
// @evidence contracts/testing.md#distinguishing-cases A failed check of a loaded Program reports a complete population, while a missing Program reports none and no completeness.
// @evidence contracts/testing.md#execution-ownership The unit owns its temporary project and runs the host in-process with buffers; no child process starts.
func TestCheckObservationsPublishCompilerPredicates(t *testing.T) {
  runBesideOthers(t)
  root := t.TempDir()
  index := []byte(`import { dependency } from "./dependency"; const value: number = "wrong"; export { value, dependency };`)
  dependency := []byte(`export const dependency = 1;`)
  for name, body := range map[string][]byte{
    "index.ts":         index,
    "dependency.ts":    dependency,
    "tsconfig.json":    []byte(`{"compilerOptions":{"skipDefaultLibCheck":true,"strict":true,"noEmit":true},"files":["index.ts"]}`),
    "lint.config.json": []byte(`{"rules":{}}`),
  } {
    if err := os.WriteFile(filepath.Join(root, name), body, 0o644); err != nil {
      t.Fatal(err)
    }
  }
  output := filepath.Join(root, "check.json")
  var stdout, stderr bytes.Buffer
  status := checkFixture([]string{"--cwd=" + root, "--tsconfig=tsconfig.json", "--plugins-json=" + lintManifestWithConfig(t, map[string]any{"configFile": "./lint.config.json"}), "--check-observations-json=" + output}, &stdout, &stderr)
  if status != 2 || !bytes.Contains(stderr.Bytes(), []byte("TS2322")) {
    t.Fatalf("failed standalone check: status=%d stderr=%s", status, &stderr)
  }
  var envelope struct {
    CompilerObservations         map[string]inputledger.Observation `json:"compilerObservations"`
    CompilerObservationsComplete bool                               `json:"compilerObservationsComplete"`
  }
  read := func(name string) {
    t.Helper()
    body, err := os.ReadFile(name)
    if err != nil {
      t.Fatal(err)
    }
    envelope.CompilerObservations = nil
    envelope.CompilerObservationsComplete = false
    if err := json.Unmarshal(body, &envelope); err != nil {
      t.Fatal(err)
    }
  }
  read(output)
  if !envelope.CompilerObservationsComplete {
    t.Errorf("failed check withheld its compiler population: %#v", envelope.CompilerObservations)
  }
  for name, body := range map[string][]byte{"index.ts": index, "dependency.ts": dependency} {
    sum := sha256.Sum256(body)
    observation, found := envelope.CompilerObservations[filepath.Join(root, name)]
    if !found || observation.ReadFile == nil || !observation.ReadFile.OK || observation.ReadFile.Hash != hex.EncodeToString(sum[:]) {
      t.Errorf("compiler read of %s: %#v", name, observation)
    }
  }
  for name := range envelope.CompilerObservations {
    if !filepath.IsAbs(name) {
      t.Errorf("compiler predicate outside native absolute coordinates: %q", name)
    }
  }

  var missing *program
  nilOutput := filepath.Join(root, "nil.json")
  if err := missing.writeCheckObservations(nilOutput); err != nil {
    t.Fatal(err)
  }
  read(nilOutput)
  if envelope.CompilerObservations != nil || envelope.CompilerObservationsComplete {
    t.Fatal("nil Program gained compiler observation authority")
  }
}
