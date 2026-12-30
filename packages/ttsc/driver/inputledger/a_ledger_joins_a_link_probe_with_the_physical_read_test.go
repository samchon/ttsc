package inputledger

import (
  "crypto/sha256"
  "encoding/hex"
  "errors"
  "os"
  "path/filepath"
  "runtime"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestALedgerJoinsALinkProbeWithThePhysicalRead verifies that a file found
// through a linked folder is proven by the read of the physical file.
//
// The compiler resolves an import by the linked name and reads the source by its
// physical one. Without the join the linked name has no text, and no proof.
//
//  1. Find a file through a linked folder, and read it by its physical path.
//  2. Require the digest of the text and the physical file as the proof of the
//     linked name.
//
// @evidence contracts/testing.md#behavioral-verification A probe through a link and a read of its target pass through a ledger over the disk, and the proof of the linked name is read.
// @evidence contracts/testing.md#independent-expectations The expected physical path and bytes come from the test's own directory layout and literal file contents.
// @evidence contracts/testing.md#distinguishing-cases The linked spelling and the physical spelling differ, so a proof keyed on the lexical path alone fails.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary folder with one link, a junction on Windows. It starts no process, and it skips a POSIX host that refuses the link.
func TestALedgerJoinsALinkProbeWithThePhysicalRead(t *testing.T) {
  root := t.TempDir()
  target := filepath.Join(root, "target")
  if err := os.Mkdir(target, 0o755); err != nil {
    t.Fatal(err)
  }
  physical := filepath.Join(target, "value.js")
  contents := "export const value = true;\n"
  if err := os.WriteFile(physical, []byte(contents), 0o644); err != nil {
    t.Fatal(err)
  }
  alias := filepath.Join(root, "alias")
  if runtime.GOOS == "windows" {
    if err := windowsjunction.Create(alias, target); err != nil {
      t.Fatalf("create owned directory junction: %v", err)
    }
  } else if err := os.Symlink(target, alias); err != nil {
    if errors.Is(err, os.ErrPermission) {
      t.Skipf("host denied permission for the owned directory symlink fixture: %v", err)
    }
    t.Fatalf("create owned directory symlink: %v", err)
  }
  lexical := filepath.Join(alias, "value.js")
  ledger := New(osvfs.FS())
  if !ledger.FileExists(tspath.RootedFilePathFromAbsolute(lexical)) {
    t.Fatal("selected lexical alias was not found")
  }
  if _, ok := ledger.ReadFile(tspath.RootedFilePathFromAbsolute(physical)); !ok {
    t.Fatal("selected physical source was not read")
  }

  digest := sha256.Sum256([]byte(contents))
  proof, failure := ledger.Prove(lexical)
  if failure != "" || proof.ReadFile == nil || proof.ReadFile.Hash != hex.EncodeToString(digest[:]) {
    t.Fatalf("alias proof = %+v, failure %q", proof.ReadFile, failure)
  }
  if proof.Realpath == nil {
    t.Fatalf("alias proof realpath = nil, want %q", physical)
  }
  actualInfo, err := os.Stat(proof.Realpath.Path)
  if err != nil {
    t.Fatal(err)
  }
  expectedInfo, err := os.Stat(physical)
  if err != nil {
    t.Fatal(err)
  }
  if !os.SameFile(actualInfo, expectedInfo) {
    t.Fatalf("alias proof realpath = %q, want %q", proof.Realpath.Path, physical)
  }
}
