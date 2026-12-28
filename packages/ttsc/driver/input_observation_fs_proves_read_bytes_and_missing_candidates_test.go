package driver

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// @evidence contracts/testing.md#behavioral-verification The proof reports the SHA-256 of the bytes the compiler read, a realpath for the read file, an existence-only failure for an unread file and an observed-missing state for an absent candidate.
// @evidence contracts/testing.md#independent-expectations The expected digest is computed independently from the literal file contents with crypto/sha256.
// @evidence contracts/testing.md#distinguishing-cases An existence-only check, a read and a missing candidate are three distinct states with different proof outcomes.
// @evidence contracts/testing.md#execution-ownership TestInputObservationFSProvesReadBytesAndMissingCandidates is a Go unit test inside the driver package: it calls the unexported operation in-process with literal inputs or a temporary directory, installing no consumer and starting no product process.
func TestInputObservationFSProvesReadBytesAndMissingCandidates(t *testing.T) {
  root := t.TempDir()
  file := filepath.Join(root, "selected.ts")
  missing := filepath.Join(root, "superseding.ts")
  contents := "export const selected = true;\n"
  if err := os.WriteFile(file, []byte(contents), 0o644); err != nil {
    t.Fatal(err)
  }
  observed := newInputObservationFS(DefaultFS())
  if !observed.FileExists(shimtspath.RootedFilePathFromAbsolute(file)) {
    t.Fatal("selected file was not found")
  }
  if _, _, failure := observed.proof(file); failure != inputProofContentUnavailable {
    t.Fatalf("existence-only proof failure = %q, want %q", failure, inputProofContentUnavailable)
  }
  if _, ok := observed.ReadFile(shimtspath.RootedFilePathFromAbsolute(file)); !ok {
    t.Fatal("selected file was not read")
  }
  if observed.FileExists(shimtspath.RootedFilePathFromAbsolute(missing)) {
    t.Fatal("missing candidate unexpectedly exists")
  }

  digest := sha256.Sum256([]byte(contents))
  wantHash := hex.EncodeToString(digest[:])
  hash, realpath, failure := observed.proof(file)
  if failure != "" || hash == nil || *hash != wantHash {
    t.Fatalf("selected proof hash = %v, failure %q", hash, failure)
  }
  wantRealpath, err := filepath.EvalSymlinks(file)
  if err != nil {
    t.Fatal(err)
  }
  if realpath == nil || filepath.Clean(*realpath) != filepath.Clean(wantRealpath) {
    t.Fatalf("selected proof realpath = %v, want %q", realpath, wantRealpath)
  }
  hash, realpath, failure = observed.proof(missing)
  if failure != "" || hash != nil || realpath != nil {
    t.Fatalf("missing proof = %v, %v, failure %q", hash, realpath, failure)
  }
}
