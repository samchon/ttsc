//go:build !js || !wasm

package linthost

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestProjectInputReaderDistinguishesAbsentEntries verifies that creating a
// dangling link invalidates a missing Lstat answer (#3571).
//
//  1. Observe an absent path with both Stat and Lstat and publish the records.
//  2. Create a link, remove its target and compare the two native answers.
//  3. Require a separate entry predicate for the original Lstat.
//
// @evidence contracts/testing.md#behavioral-verification The reader publishes native predicates through the Program's sidecar assembly.
// @evidence contracts/testing.md#independent-expectations The version one entry format hashes the missing kind followed by a zero byte. The native calls confirm which answer changed.
// @evidence contracts/testing.md#distinguishing-cases Stat still reports absence while Lstat succeeds on the dangling entry.
// @evidence contracts/testing.md#execution-ownership The temporary directory owns a native directory link or junction and an empty target.
func TestProjectInputReaderDistinguishesAbsentEntries(t *testing.T) {
  root := t.TempDir()
  name, target := filepath.Join(root, "entry"), filepath.Join(root, "target")
  reader := newProjectInputReader(newInputObservationFS(osvfs.FS()))
  if _, err := reader.Stat(name); !os.IsNotExist(err) {
    t.Fatalf("initial Stat: %v", err)
  }
  if _, err := reader.Lstat(name); !os.IsNotExist(err) {
    t.Fatalf("initial Lstat: %v", err)
  }
  observations := map[string]transformInputObservation{}
  failures := map[string]string{}
  p := &program{inputReader: reader}
  p.attachRulePredicates(observations, failures, func(path string) string { return path })
  if err := os.Mkdir(target, 0o755); err != nil {
    t.Fatal(err)
  }
  linkWorkspaceDirectory(t, name, target)
  if err := os.Remove(target); err != nil {
    t.Fatal(err)
  }
  if _, err := os.Stat(name); !os.IsNotExist(err) {
    t.Fatalf("dangling Stat: %v", err)
  }
  if _, err := os.Lstat(name); err != nil {
    t.Fatalf("dangling Lstat: %v", err)
  }
  sum := sha256.Sum256([]byte("missing\x00"))
  predicates := observations[name].NativePredicates
  if reader.incomplete || len(failures) != 0 || len(predicates) != 1 || predicates[0].Kind != "entry" ||
    predicates[0].Digest != hex.EncodeToString(sum[:]) || predicates[0].Realpath != nil {
    t.Fatalf("missing Lstat did not prove entry absence: %+v", predicates)
  }
}
