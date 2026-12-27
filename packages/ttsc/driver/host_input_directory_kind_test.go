package driver

import (
  "crypto/sha256"
  "fmt"
  "os"
  "path/filepath"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/configevaluations"
)

// TestHostInputDirectoryKind verifies that a directory proof cannot keep a
// preamble or a config evaluation after the candidate becomes a file (#3343).
//
//  1. Report a directory with the protocol's fingerprint and physical path.
//  2. Replace it with a file containing the exact marker bytes.
//  3. Restore the directory and require both consumers to accept it again.
//
// @evidence contracts/testing.md#behavioral-verification The Program and config evaluation replay their own observations against the same candidate.
// @evidence contracts/testing.md#independent-expectations The marker comes from the documented literal. Only the directory satisfies the reported kind.
// @evidence contracts/testing.md#distinguishing-cases The resolved name and digest stay constant through a change of kind and recovery.
// @evidence contracts/testing.md#execution-ownership A Go unit reports through the plugin context in a temporary directory without starting a compiler.
func TestHostInputDirectoryKind(t *testing.T) {
  root := t.TempDir()
  input := filepath.Join(root, "candidate")
  if err := os.Mkdir(input, 0o700); err != nil {
    t.Fatal(err)
  }
  marker := []byte("ttsc:host-input:directory\x00")
  hash := fmt.Sprintf("%x", sha256.Sum256(marker))
  target := configevaluations.PhysicalPath(input)
  program := &Program{plugins: linkedPluginState{cwd: root, inputs: newPluginHostInputScopes(), declarations: newPluginFileDeclarations()}}
  ctx := program.plugins.contextAt(0, PluginEntry{})
  ctx.ReportHostInputHash(input, &hash)
  ctx.ReportHostInputRealpath(input, target)
  evaluation := configevaluations.Evaluation{
    Complete: true, Inputs: []string{input},
    Hashes:    map[string]*string{input: &hash},
    Realpaths: map[string]*string{input: target},
  }
  check := func() {
    t.Helper()
    if !evaluation.Proven() || !evaluation.Current() || !program.PreambleIsCurrent() {
      t.Fatal("a directory lost its proof")
    }
  }
  check()
  if err := os.Remove(input); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(input, marker, 0o600); err != nil {
    t.Fatal(err)
  }
  if program.PreambleIsCurrent() {
    t.Error("a marker file kept the directory preamble")
  }
  if evaluation.Current() {
    t.Error("a marker file kept the directory evaluation")
  }
  if err := os.Remove(input); err != nil {
    t.Fatal(err)
  }
  withheld := evaluation
  withheld.Hashes = nil
  if withheld.Current() {
    t.Error("a withheld fingerprint proved absence")
  }
  if err := os.Mkdir(input, 0o700); err != nil {
    t.Fatal(err)
  }
  check()
}
