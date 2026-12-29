package pathidentity

import (
  "errors"
  "fmt"
  "io/fs"
  "syscall"
  "testing"
)

// TestFromURIAndErrorClassification verifies file URI decoding across both
// Windows ('\\') and POSIX ('/') path-separator rules, error propagation, and
// namesNothing error classification.
//
//  1. Decode Windows drive-root, Windows nested-drive, UNC share, localhost,
//     and POSIX file URIs via fromURI with an identity abs callback.
//  2. Reject malformed URIs, non-file schemes, empty paths, and abs errors.
//  3. Verify namesNothing accepts ErrNotExist and ENOTDIR (direct and wrapped)
//     and rejects ErrPermission and nil.
//
// @evidence contracts/testing.md#behavioral-verification Exercises fromURI across Windows and POSIX separators and namesNothing across OS error categories directly.
// @evidence contracts/testing.md#independent-expectations Expected decoded paths, rejection cases, and error-classification booleans come directly from RFC 8089 and the pathidentity contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes Windows drive stripping (including bare drive root /C: -> C:/) from POSIX preservation, UNC host from localhost, and ENOTDIR/ErrNotExist from ErrPermission.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test with no filesystem I/O or subprocesses.
func TestFromURIAndErrorClassification(t *testing.T) {
  t.Parallel()
  identityAbs := func(p string) (string, error) { return p, nil }
  failingAbs := func(string) (string, error) { return "", errors.New("abs failed") }

  for _, tc := range []struct {
    name string
    uri  string
    sep  byte
    want string
  }{
    {"windows drive path", "file:///C:/repo/index.ts", '\\', "C:/repo/index.ts"},
    {"windows bare drive root", "file:///C:", '\\', "C:/"},
    {"windows localhost drive", "file://localhost/D:/work/a.ts", '\\', "D:/work/a.ts"},
    {"windows UNC share", "file://server/share/a.ts", '\\', "//server/share/a.ts"},
    {"posix path", "file:///tmp/repo/index.ts", '/', "/tmp/repo/index.ts"},
    {"posix preserves colon path", "file:///C:/repo/index.ts", '/', "/C:/repo/index.ts"},
    {"posix host share", "file://host/share/a.ts", '/', "//host/share/a.ts"},
  } {
    got, err := fromURI(tc.uri, tc.sep, identityAbs)
    if err != nil || got != tc.want {
      t.Errorf("%s: got (%q, %v), want (%q, nil)", tc.name, got, err, tc.want)
    }
  }

  for _, bad := range []string{"://bad", "https://example.com/a.ts", "file://host"} {
    if _, err := fromURI(bad, '/', identityAbs); err == nil {
      t.Errorf("fromURI(%q) unexpectedly succeeded", bad)
    }
  }
  if _, err := fromURI("file:///tmp/a.ts", '/', failingAbs); err == nil {
    t.Error("expected abs error to propagate")
  }

  if !namesNothing(fs.ErrNotExist) || !namesNothing(syscall.ENOTDIR) || !namesNothing(fmt.Errorf("wrap: %w", syscall.ENOTDIR)) {
    t.Error("namesNothing failed to classify missing/ENOTDIR errors")
  }
  if namesNothing(fs.ErrPermission) || namesNothing(nil) {
    t.Error("namesNothing misclassified permission or nil error as missing")
  }
}
