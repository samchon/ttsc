package lspserver

import (
  "path/filepath"
  "strings"
  "testing"
)

// TestLSPFileURIsNameLocalAndSharedFiles verifies the path that a document
// address stands for.
//
// Every comparison of a document with the disk begins here. The host of an
// address names a share, except localhost, which RFC 8089 gives the meaning of
// no host. An address that names no file must not become the working directory.
//
//  1. Convert a local address, its localhost form and one with escaped
//     characters.
//  2. Convert an address with a host.
//  3. Require a refusal for every address without a path or of another scheme.
//
// @evidence contracts/testing.md#behavioral-verification The conversion returns the native path of each file address and refuses the rest.
// @evidence contracts/testing.md#independent-expectations The local expectation is the temporary path that the address was built from, and the share is written out by hand.
// @evidence contracts/testing.md#distinguishing-cases The local rows share one path and differ in the host and the escaping. The refused rows lack the path, the slashes, the scheme or valid syntax.
// @evidence contracts/testing.md#execution-ownership The unit calls the real conversion and touches no file.
func TestLSPFileURIsNameLocalAndSharedFiles(t *testing.T) {
  local := filepath.Join(t.TempDir(), "a b.ts")
  path := strings.ReplaceAll(strings.TrimPrefix(testFileURI(local), "file://"), " ", "%20")
  for uri, want := range map[string]string{
    "file://" + path:           local,
    "file://localhost" + path:  local,
    "file://LOCALHOST" + path:  local,
    "file://server/share/a.ts": filepath.Clean(filepath.FromSlash("//server/share/a.ts")),
  } {
    if got, ok := filePathFromURI(uri); !ok || got != want {
      t.Errorf("%s names %q, %v; want %q", uri, got, ok, want)
    }
  }
  for _, uri := range []string{"", "file://", "file:a.ts", "https://example.com/a.ts", "untitled:Untitled-1", "file:///%zz"} {
    if got, ok := filePathFromURI(uri); ok || got != "" {
      t.Errorf("%q names %q, %v; want no file", uri, got, ok)
    }
  }
}
