package lspserver

import (
  "errors"
  "os"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/pathidentity"
)

// TestProjectInputPlatformRules verifies cross-platform junction detection and
// missing-directory ASCII case folding in projectInputEntryIsLinkFor and
// projectInputPhysicalPathKeyFor across both Windows and Linux policies.
//
//  1. Verify projectInputEntryIsLinkFor returns true for symlinks on any OS,
//     true for irregular entries on Windows whose readlink succeeds, and false
//     on non-Windows or when readlink fails.
//  2. Verify projectInputPhysicalPathKeyFor folds ASCII A-Z (and preserves
//     non-ASCII letters) in missing segments only on Windows when CaseIn
//     reports CaseIgnored, preserves case on Linux or CaseTold folders, and
//     appends "/" when the key equals the volume name.
//
// @evidence contracts/testing.md#behavioral-verification Exercises projectInputEntryIsLinkFor and projectInputPhysicalPathKeyFor directly with both "windows" and "linux" platform arguments.
// @evidence contracts/testing.md#independent-expectations Expected booleans and folded/unfolded slash keys follow the launcher LSPProjectInputDigest parity contract directly.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes Windows junctions from Linux irregular files, CaseIgnored from CaseTold, ASCII A-Z from non-ASCII letters, and bare volume roots from subdirectories.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test with injected filesystem callbacks and zero OS disk I/O.
func TestProjectInputPlatformRules(t *testing.T) {
  t.Parallel()
  readlinkOK := func(string) (string, error) { return "/target", nil }
  readlinkErr := func(string) (string, error) { return "", errors.New("not a link") }

  if !projectInputEntryIsLinkFor("/a", os.ModeSymlink, "linux", readlinkErr) {
    t.Error("symlink was not recognized as link on linux")
  }
  if !projectInputEntryIsLinkFor("C:/a", os.ModeIrregular, "windows", readlinkOK) {
    t.Error("windows irregular junction with readlink target was not recognized as link")
  }
  if projectInputEntryIsLinkFor("C:/a", os.ModeIrregular, "windows", readlinkErr) {
    t.Error("windows irregular entry failing readlink was wrongly recognized as link")
  }
  if projectInputEntryIsLinkFor("/a", os.ModeIrregular, "linux", readlinkOK) {
    t.Error("linux irregular entry was wrongly treated as junction")
  }
  if projectInputEntryIsLinkFor("C:/a", 0, "windows", readlinkOK) {
    t.Error("regular file was wrongly recognized as link")
  }

  // Windows CaseIgnored folds ASCII A-Z in missing segments, keeping non-ASCII.
  gotWinFold := projectInputPhysicalPathKeyFor(
    "C:/Repo/Missing/Sub\u00c9",
    "windows",
    func(string) (string, []string, bool) { return "C:/Repo", []string{"Missing", "Sub\u00c9"}, true },
    func(string) pathidentity.LetterCase { return pathidentity.CaseIgnored },
    func(string) string { return "C:" },
  )
  if gotWinFold != "C:/Repo/missing/sub\u00c9" {
    t.Fatalf("windows CaseIgnored key = %q, want %q", gotWinFold, "C:/Repo/missing/sub\u00c9")
  }

  // Windows CaseTold and Linux preserve missing segment case.
  gotWinTold := projectInputPhysicalPathKeyFor(
    "C:/Repo/Missing",
    "windows",
    func(string) (string, []string, bool) { return "C:/Repo", []string{"Missing"}, true },
    func(string) pathidentity.LetterCase { return pathidentity.CaseTold },
    func(string) string { return "C:" },
  )
  if gotWinTold != "C:/Repo/Missing" {
    t.Fatalf("windows CaseTold key = %q, want %q", gotWinTold, "C:/Repo/Missing")
  }
  gotLinux := projectInputPhysicalPathKeyFor(
    "/repo/Missing",
    "linux",
    func(string) (string, []string, bool) { return "/repo", []string{"Missing"}, true },
    func(string) pathidentity.LetterCase { return pathidentity.CaseIgnored },
    func(string) string { return "" },
  )
  if gotLinux != "/repo/Missing" {
    t.Fatalf("linux key = %q, want %q", gotLinux, "/repo/Missing")
  }

  // Bare volume root appends trailing slash on both Windows and POSIX.
  gotVolume := projectInputPhysicalPathKeyFor(
    "//server/share",
    "windows",
    func(string) (string, []string, bool) { return "//server/share", nil, true },
    func(string) pathidentity.LetterCase { return pathidentity.CaseIgnored },
    func(string) string { return "//server/share" },
  )
  if gotVolume != "//server/share/" {
    t.Fatalf("bare volume key = %q, want %q", gotVolume, "//server/share/")
  }
}
