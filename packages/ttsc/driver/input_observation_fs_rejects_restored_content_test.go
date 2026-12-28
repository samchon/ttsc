package driver

import (
  "os"
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// @evidence contracts/testing.md#behavioral-verification The observing filesystem fails the proof with inputProofContentChanged after a file read as A is changed to B and then restored to A.
// @evidence contracts/testing.md#independent-expectations The three contents A, B and A and the expected failure constant are written literally.
// @evidence contracts/testing.md#distinguishing-cases A-B-A is the case a final-state comparison would accept; the second read of B makes the observation fail even though the bytes match again.
// @evidence contracts/testing.md#execution-ownership TestInputObservationFSRejectsRestoredContent is a Go unit test inside the driver package: it calls the unexported operation in-process with literal inputs or a temporary directory, installing no consumer and starting no product process.
func TestInputObservationFSRejectsRestoredContent(t *testing.T) {
  root := t.TempDir()
  file := filepath.Join(root, "external.d.ts")
  if err := os.WriteFile(file, []byte("A"), 0o644); err != nil {
    t.Fatal(err)
  }
  observed := newInputObservationFS(DefaultFS())
  if contents, ok := observed.ReadFile(shimtspath.RootedFilePathFromAbsolute(file)); !ok || contents != "A" {
    t.Fatalf("first read = %q, %v", contents, ok)
  }
  if err := os.WriteFile(file, []byte("B"), 0o644); err != nil {
    t.Fatal(err)
  }
  if contents, ok := observed.ReadFile(shimtspath.RootedFilePathFromAbsolute(file)); !ok || contents != "B" {
    t.Fatalf("second read = %q, %v", contents, ok)
  }
  if err := os.WriteFile(file, []byte("A"), 0o644); err != nil {
    t.Fatal(err)
  }
  if _, _, failure := observed.proof(file); failure != inputProofContentChanged {
    t.Fatalf("A-B-A proof failure = %q, want %q", failure, inputProofContentChanged)
  }
}
