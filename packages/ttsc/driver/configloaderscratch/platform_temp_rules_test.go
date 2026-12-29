package configloaderscratch

import (
  "errors"
  "os/user"
  "path/filepath"
  "testing"
)

// TestPlatformTempRules verifies the OS-dependent temp directory, account home,
// and path-equality rules for both Windows and POSIX platforms independently of
// the host OS.
//
//  1. Exercise platformTempDir for POSIX, Windows success, and Windows home
//     lookup failure.
//  2. Exercise accountHomeFor for Windows current-user lookup, POSIX uid
//     lookup, lookup errors, relative home, and canonicalization failure.
//  3. Exercise samePathFor for empty inputs, case-folded Windows paths, and
//     case-sensitive POSIX paths.
//
// @evidence contracts/testing.md#behavioral-verification Calls platformTempDir, accountHomeFor, and samePathFor directly with both "windows" and "linux" platform arguments.
// @evidence contracts/testing.md#independent-expectations Expected paths, empty refusal returns, and case-equality booleans follow the documented platform rules directly.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes Windows vs Linux branches for all three helpers plus every error and relative-home guard.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test with injected lookup callbacks and t.TempDir, starting no subprocesses.
func TestPlatformTempRules(t *testing.T) {
  t.Parallel()
  root := t.TempDir()
  boom := errors.New("lookup failed")

  if got := platformTempDir("linux", func() (string, error) { return "", boom }); got != "/tmp" {
    t.Fatalf("linux platformTempDir = %q, want /tmp", got)
  }
  if got := platformTempDir("windows", func() (string, error) { return "", boom }); got != "" {
    t.Fatalf("windows platformTempDir on error = %q, want empty", got)
  }
  wantWinTemp := filepath.Join(root, "AppData", "Local", "Temp")
  if got := platformTempDir("windows", func() (string, error) { return root, nil }); got != wantWinTemp {
    t.Fatalf("windows platformTempDir = %q, want %q", got, wantWinTemp)
  }

  canonicalOK := func(p string) (string, error) { return p, nil }
  canonicalErr := func(string) (string, error) { return "", boom }
  winUser := func() (*user.User, error) { return &user.User{HomeDir: root}, nil }
  winUserErr := func() (*user.User, error) { return nil, boom }
  posixLookup := func(uid string) (*user.User, error) {
    if uid != "1000" {
      return nil, boom
    }
    return &user.User{HomeDir: root}, nil
  }
  posixLookupErr := func(string) (*user.User, error) { return nil, boom }
  uid1000 := func() int { return 1000 }

  if got := accountHomeFor("windows", winUser, posixLookupErr, uid1000, canonicalOK); got != root {
    t.Fatalf("windows accountHomeFor = %q, want %q", got, root)
  }
  if got := accountHomeFor("windows", winUserErr, posixLookup, uid1000, canonicalOK); got != "" {
    t.Fatalf("windows accountHomeFor error = %q, want empty", got)
  }
  if got := accountHomeFor("linux", winUserErr, posixLookup, uid1000, canonicalOK); got != root {
    t.Fatalf("linux accountHomeFor = %q, want %q", got, root)
  }
  if got := accountHomeFor("linux", winUser, posixLookupErr, uid1000, canonicalOK); got != "" {
    t.Fatalf("linux accountHomeFor error = %q, want empty", got)
  }
  relUser := func() (*user.User, error) { return &user.User{HomeDir: "relative/home"}, nil }
  if got := accountHomeFor("windows", relUser, posixLookupErr, uid1000, canonicalOK); got != "" {
    t.Fatalf("relative accountHomeFor = %q, want empty", got)
  }
  if got := accountHomeFor("windows", winUser, posixLookupErr, uid1000, canonicalErr); got != "" {
    t.Fatalf("canonical error accountHomeFor = %q, want empty", got)
  }

  if samePathFor("windows", "", root) || samePathFor("linux", root, "") {
    t.Fatal("empty path matched non-empty path")
  }
  if !samePathFor("windows", "/Users/Alice", "/users/alice") {
    t.Fatal("windows samePathFor failed to fold case")
  }
  if samePathFor("linux", "/Users/Alice", "/users/alice") {
    t.Fatal("linux samePathFor wrongly folded case")
  }
  if !samePathFor("linux", "/users/alice", "/users/alice") {
    t.Fatal("linux samePathFor rejected identical paths")
  }
}
