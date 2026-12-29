package lspserver

import (
  "crypto/sha256"
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// TestLSPReloadFileFingerprintNamesEveryKind verifies the digest of a selected
// file for each thing that can stand in its place.
//
// The launcher computes the same digest in JavaScript. An entry that both sides
// read differently would look changed at every start.
//
//  1. Hash a file, an absent name and a directory.
//  2. Take the permission to read from the file. If the system enforces that,
//     require the digest of an absent file.
//
// @evidence contracts/testing.md#behavioral-verification The function returns the authored frame of each kind.
// @evidence contracts/testing.md#independent-expectations Each expected digest is the SHA-256 of bytes that are written out here: the kind, a null byte and the content.
// @evidence contracts/testing.md#distinguishing-cases A regular file, a missing one, another kind and an unreadable one lead to different branches. The kinds keep their digests apart.
// @evidence contracts/testing.md#execution-ownership The unit reads its own temporary files. The last step does not run for a user whom permissions do not bind, such as root, and on Windows.
func TestLSPReloadFileFingerprintNamesEveryKind(t *testing.T) {
  root := t.TempDir()
  file := filepath.Join(root, "config.ts")
  if err := os.WriteFile(file, []byte("export {}"), 0o600); err != nil {
    t.Fatal(err)
  }
  require := func(location, frame string) {
    t.Helper()
    if got, want := projectInputReloadFileDigest(location), fmt.Sprintf("%x", sha256.Sum256([]byte(frame))); got != want {
      t.Errorf("%s: %s, want the digest of %q", location, got, frame)
    }
  }
  require(file, "file\x00export {}")
  require(filepath.Join(root, "absent.ts"), "missing\x00")
  require(root, "other\x00")
  if err := os.Chmod(file, 0); err != nil {
    t.Fatal(err)
  }
  if opened, err := os.Open(file); err == nil {
    _ = opened.Close()
    return
  }
  require(file, "missing\x00")
}
