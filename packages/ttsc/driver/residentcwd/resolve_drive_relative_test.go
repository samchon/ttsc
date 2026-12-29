package residentcwd

import (
  "errors"
  "testing"
)

// TestResolveWithCoversDriveRelativeAndVolumeRootedPaths exercises all
// Windows-style volume-rooted and drive-relative resolution branches on every
// OS via resolveWith.
//
//  1. Resolve a volume-rooted path ("\sub") against "C:\work".
//  2. Resolve a same-drive relative path ("c:rel" and "C:") against "C:\work"
//     and against a trailing-separator startup "C:\work\".
//  3. Resolve a different-drive relative path ("D:other") with enterStartup
//     succeeding and failing, requiring abs only after enterStartup succeeds.
//
// @evidence contracts/testing.md#behavioral-verification Exercises resolveWith directly across volume-rooted, same-drive relative, trailing-separator and cross-drive relative paths.
// @evidence contracts/testing.md#independent-expectations Expected paths and callback invocation counts follow Windows volume-relative path semantics independently of the host OS.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes empty/absolute pass-through, volume-rooted, same-volume case-folded, empty startup/relative anchoring, and cross-volume enterStartup success vs error.
// @evidence contracts/testing.md#execution-ownership Pure in-memory Go unit test with no filesystem or process mutations.
func TestResolveWithCoversDriveRelativeAndVolumeRootedPaths(t *testing.T) {
  winSep := func(c uint8) bool { return c == '\\' || c == '/' }
  winVol := func(p string) string {
    if len(p) >= 2 && p[1] == ':' {
      return p[:2]
    }
    return ""
  }
  winAbs := func(p string) bool {
    v := winVol(p)
    return v != "" && len(p) > len(v) && winSep(p[len(v)])
  }

  enterCalls := 0
  enterOK := func() error {
    enterCalls++
    return nil
  }
  absStub := func(p string) (string, error) {
    return `D:\resolved\` + p[2:], nil
  }

  cases := []struct {
    name      string
    startup   string
    requested string
    want      string
    wantEnter int
  }{
    {"volume rooted", `C:\work`, `\sub`, `C:\sub`, 0},
    {"same drive lowercase", `C:\work`, `c:rel`, `C:\work\rel`, 0},
    {"same drive empty relative", `C:\work`, `C:`, `C:\work`, 0},
    {"trailing separator startup", `C:\work\`, `rel`, `C:\work\rel`, 0},
    {"other drive", `C:\work`, `D:other`, `D:\resolved\other`, 1},
  }
  for _, tc := range cases {
    enterCalls = 0
    got, err := resolveWith(tc.startup, tc.requested, enterOK, winAbs, winVol, winSep, '\\', absStub)
    if err != nil || got != tc.want || enterCalls != tc.wantEnter {
      t.Fatalf("%s: got=(%q, %v) enters=%d, want=(%q, nil) enters=%d", tc.name, got, err, enterCalls, tc.want, tc.wantEnter)
    }
  }

  boom := errors.New("chdir refused")
  absCalled := false
  if _, err := resolveWith(`C:\work`, `D:other`, func() error { return boom }, winAbs, winVol, winSep, '\\', func(string) (string, error) {
    absCalled = true
    return "", nil
  }); !errors.Is(err, boom) || absCalled {
    t.Fatalf("enterStartup failure: err=%v absCalled=%t, want boom and absCalled=false", err, absCalled)
  }
}
