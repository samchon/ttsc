package driver

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "testing"

  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// @evidence contracts/testing.md#behavioral-verification The proof hash covers the BOM-stripped text the compiler decoded rather than the raw bytes on disk.
// @evidence contracts/testing.md#independent-expectations The expected digest is computed from the literal decoded text, and the file is written with an explicit UTF-8 BOM.
// @evidence contracts/testing.md#distinguishing-cases A BOM-prefixed file distinguishes hashing the decoded text from hashing the raw bytes.
// @evidence contracts/testing.md#execution-ownership TestInputObservationFSHashesCompilerDecodedText is a Go unit test inside the driver package: it calls the unexported operation in-process with literal inputs or a temporary directory, installing no consumer and starting no product process.
func TestInputObservationFSHashesCompilerDecodedText(t *testing.T) {
  root := t.TempDir()
  file := filepath.Join(root, "bom.ts")
  text := "export const value = true;\n"
  raw := append([]byte{0xef, 0xbb, 0xbf}, []byte(text)...)
  if err := os.WriteFile(file, raw, 0o644); err != nil {
    t.Fatal(err)
  }
  observed := newInputObservationFS(DefaultFS())
  contents, ok := observed.ReadFile(shimtspath.RootedFilePathFromAbsolute(file))
  if !ok || contents != text {
    t.Fatalf("compiler read = %q, %v; want decoded text", contents, ok)
  }
  digest := sha256.Sum256([]byte(text))
  hash, _, failure := observed.proof(file)
  if failure != "" || hash == nil || *hash != hex.EncodeToString(digest[:]) {
    t.Fatalf("decoded proof hash = %v, failure %q", hash, failure)
  }
}
