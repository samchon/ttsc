package lspserver

import (
  "crypto/sha256"
  "fmt"
  "os"
  "path/filepath"
  "runtime"
  "testing"
)

// TestLSPReloadDirectoryThatCannotBeEnteredKeepsItsListing verifies the digest
// of a reload directory whose names can be read while its entries cannot be
// reached.
//
// The launcher takes the kinds from the listing. The host asked for each entry
// again, was refused, and called the directory missing, so an unchanged one
// ended the plugin selection from the start of the session.
//
//  1. Put a file, a directory and a link into a directory of mode 0444.
//  2. Require the hash of the text the launcher writes for it, with the link's
//     target marked as unreadable.
//
// @evidence contracts/testing.md#behavioral-verification The host's own digest function reads a directory whose permissions the operating system enforces.
// @evidence contracts/testing.md#independent-expectations The hashed text is written out by hand from the names, their kinds and the marker of LSPProjectInputDigest.ts.
// @evidence contracts/testing.md#distinguishing-cases A file, a directory and a link stand together, so a host that asks for any of them again, or drops the one it cannot read, prints another hash.
// @evidence contracts/testing.md#execution-ownership One in-process call over a temporary directory. Windows has no such permission and the root user passes it, so both skip.
func TestLSPReloadDirectoryThatCannotBeEnteredKeepsItsListing(t *testing.T) {
  if runtime.GOOS == "windows" || os.Geteuid() == 0 {
    t.Skip("no directory can be listed and not entered here")
  }
  directory := filepath.Join(t.TempDir(), "rules")
  if err := os.MkdirAll(filepath.Join(directory, "nested"), 0o755); err != nil {
    t.Fatal(err)
  }
  if err := os.WriteFile(filepath.Join(directory, "file.cjs"), nil, 0o644); err != nil {
    t.Fatal(err)
  }
  if err := os.Symlink("file.cjs", filepath.Join(directory, "link.cjs")); err != nil {
    t.Fatal(err)
  }
  if err := os.Chmod(directory, 0o444); err != nil {
    t.Fatal(err)
  }
  t.Cleanup(func() { _ = os.Chmod(directory, 0o755) })

  text := "file.cjs\x00file\x00" + "\x00" +
    "link.cjs\x00symlink\x00<unreadable>" + "\x00" +
    "nested\x00directory\x00"
  want := fmt.Sprintf("%x", sha256.Sum256([]byte(text)))
  if got := projectInputReloadDirectoryTopologyDigest(directory, nil); got != want {
    t.Fatalf("a directory that cannot be entered has the digest %s, want %s", got, want)
  }
}
