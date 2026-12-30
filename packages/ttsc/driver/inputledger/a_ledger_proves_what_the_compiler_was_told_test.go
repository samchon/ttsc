package inputledger

import (
  "crypto/sha256"
  "encoding/hex"
  "os"
  "path/filepath"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs/osvfs"
)

// TestALedgerProvesWhatTheCompilerWasTold verifies the proof of a path after
// each question about it, over a real folder.
//
// The proof has to be of the answers and not of the disk. A file that was only
// found has no text to prove, and one that was read keeps the text of that read.
//
//  1. Find a file with a byte order mark: no text is proven. Read it, and require
//     the digest of the text without the mark, with the physical path.
//  2. Ask for a file that is not there, and for a file at the place of a folder.
//     Require both answers beside each other.
//  3. Read a file, change it, read it again and put the first text back. Require
//     the contradiction, although the disk is as it was.
//  4. Ask for a path that nobody asked about and for one that is not absolute.
//
// @evidence contracts/testing.md#behavioral-verification The questions of a compiler pass through a ledger over the disk, and its proofs are read.
// @evidence contracts/testing.md#independent-expectations The digest is computed from the literal text, and the physical path is asked of the system. The published digest of a directory is the one of the host protocol.
// @evidence contracts/testing.md#distinguishing-cases A found file differs from a read one, a digest of the bytes from one of the text, and a file with two texts from one with the same bytes at both ends.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary folder. It starts no process.
func TestALedgerProvesWhatTheCompilerWasTold(t *testing.T) {
  root := t.TempDir()
  write := func(name, text string) string {
    t.Helper()
    path := filepath.Join(root, name)
    if err := os.WriteFile(path, []byte(text), 0o644); err != nil {
      t.Fatal(err)
    }
    return path
  }
  const text = "export const selected = true;\n"
  file := write("selected.ts", "\ufeff"+text)
  ledger := New(osvfs.FS())
  if !ledger.FileExists(tspath.RootedFilePathFromAbsolute(file)) {
    t.Fatal("the file was not found")
  }
  found, failure := ledger.Prove(file)
  if failure != "" || found.FileExists == nil || !*found.FileExists || found.ReadFile != nil {
    t.Errorf("a found file is proven by %+v, %q", found, failure)
  }
  if _, _, failure := found.Legacy(); failure != FailureContentUnavailable {
    t.Errorf("a found file projects to %q, want %q", failure, FailureContentUnavailable)
  }
  if contents, ok := ledger.ReadFile(tspath.RootedFilePathFromAbsolute(file)); !ok || contents != text {
    t.Fatalf("the compiler read %q, %v", contents, ok)
  }
  physical, err := filepath.EvalSymlinks(file)
  if err != nil {
    t.Fatal(err)
  }
  digest := sha256.Sum256([]byte(text))
  read, failure := ledger.Prove(file)
  hash, realpath, legacy := read.Legacy()
  if failure != "" || legacy != "" || *hash != hex.EncodeToString(digest[:]) || *realpath != filepath.Clean(physical) {
    t.Errorf("a read file is proven by %+v, %q and %q", read, failure, legacy)
  }

  missing := filepath.Join(root, "superseding.ts")
  if ledger.FileExists(tspath.RootedFilePathFromAbsolute(missing)) {
    t.Fatal("a missing file was found")
  }
  absent, failure := ledger.Prove(missing)
  if hash, realpath, legacy := absent.Legacy(); failure != "" || legacy != "" || hash != nil || realpath != nil {
    t.Errorf("a missing file is proven by %+v, %q", absent, failure)
  }
  folder := filepath.Join(root, "punycode.js")
  if err := os.Mkdir(folder, 0o755); err != nil {
    t.Fatal(err)
  }
  if ledger.FileExists(tspath.RootedFilePathFromAbsolute(folder)) || !ledger.DirectoryExists(tspath.RootedDirectoryPathFromAbsolute(folder)) {
    t.Fatal("a folder answered as a file")
  }
  both, failure := ledger.Prove(folder)
  if failure != "" || both.FileExists == nil || *both.FileExists || both.DirectoryExists == nil || !*both.DirectoryExists ||
    both.Realpath == nil || !both.Realpath.OK || !filepath.IsAbs(both.Realpath.Path) {
    t.Errorf("a folder with the name of a file is proven by %+v, %q", both, failure)
  }

  changing := write("external.d.ts", "A")
  for _, contents := range []string{"A", "B"} {
    write("external.d.ts", contents)
    if got, ok := ledger.ReadFile(tspath.RootedFilePathFromAbsolute(changing)); !ok || got != contents {
      t.Fatalf("read %q, %v, want %q", got, ok, contents)
    }
  }
  write("external.d.ts", "A")
  if _, failure := ledger.Prove(changing); failure != FailureContentChanged {
    t.Errorf("a restored file has the failure %q, want %q", failure, FailureContentChanged)
  }

  for path, want := range map[string]Failure{filepath.Join(root, "never.ts"): FailureUnobserved, "": FailureInvalidPath, "never.ts": FailureInvalidPath} {
    if _, failure := ledger.Prove(path); failure != want {
      t.Errorf("%q has the failure %q, want %q", path, failure, want)
    }
  }
}
