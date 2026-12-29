package main

import (
  "testing"
)

// TestLinknameRe pins the two //go:linkname target shapes the reachability scan
// must recognize — a package-level symbol and a (pointer-)receiver method — plus
// slashed (nested) package suffixes, and rejects non-typescript-go targets.
//
// @evidence contracts/testing.md#behavioral-verification The linkname regular expression recognizes package-level and pointer-receiver method targets, including nested package suffixes, and rejects non-typescript-go targets.
// @evidence contracts/testing.md#independent-expectations The expected package, name and hit values are literal strings written beside each input line.
// @evidence contracts/testing.md#distinguishing-cases Receiver and plain forms, slashed package suffixes and a foreign target are the decision differences.
// @evidence contracts/testing.md#execution-ownership TestLinknameRe is a Go unit test of the shim_audit tool package: it calls the analysis helper in-process on literal or synthetic type-checker values and starts no Go toolchain run.
func TestLinknameRe(t *testing.T) {
  cases := []struct {
    line     string
    wantPkg  string
    wantName string
    wantHit  bool
  }{
    {"//go:linkname checkerGetMinArgumentCount github.com/microsoft/TypeScript/tsc/internal/checker.(*Checker).getMinArgumentCount", "checker", "getMinArgumentCount", true},
    {"//go:linkname x github.com/microsoft/TypeScript/tsc/internal/checker.(Checker).foo", "checker", "foo", true},
    {"//go:linkname GetSourceFileOfNode github.com/microsoft/TypeScript/tsc/internal/ast.getSourceFileOfNode", "ast", "getSourceFileOfNode", true},
    {"//go:linkname From github.com/microsoft/TypeScript/tsc/internal/vfs/cachedvfs.From", "vfs/cachedvfs", "From", true},
    {"//go:linkname FS github.com/microsoft/TypeScript/tsc/internal/vfs/osvfs.FS", "vfs/osvfs", "FS", true},
    {"//go:linkname foo runtime.bar", "", "", false}, // not a tsgo internal target
    {"// just a comment", "", "", false},
  }
  for _, c := range cases {
    m := defaultTree.linkname.FindStringSubmatch(c.line)
    if !c.wantHit {
      if m != nil {
        t.Errorf("expected no match for %q, got %v", c.line, m)
      }
      continue
    }
    if m == nil {
      t.Errorf("expected match for %q, got none", c.line)
      continue
    }
    if m[1] != c.wantPkg || m[2] != c.wantName {
      t.Errorf("for %q: got pkg=%q name=%q, want pkg=%q name=%q", c.line, m[1], m[2], c.wantPkg, c.wantName)
    }
  }
}
