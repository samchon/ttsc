package lspserver

import (
  "testing"
)

// TestProxyOwnsCommandAndGlobAllocGuard verifies that Proxy.ownsCommand does
// not allocate per lookup on NativePluginSource, and that
// matchProjectInputGlob matches glob patterns accurately without map
// allocations.
//
//  1. Build a Proxy backed by a NativePluginSource with registered commands and
//     verify ownsCommand returns true for owned IDs and false for unknown IDs
//     with zero heap allocations per call.
//  2. Verify matchProjectInputGlob across literal, wildcard, multi-segment
//     globstar (**), and case-sensitivity inputs, and assert at most 1 heap
//     allocation per call (flat DP slice instead of two Go maps).
//
// @evidence contracts/testing.md#behavioral-verification Exercises Proxy.ownsCommand and matchProjectInputGlob directly and enforces allocation bounds via testing.AllocsPerRun.
// @evidence contracts/testing.md#independent-expectations Expected command membership, glob matches, and allocation bounds (0 for ownsCommand, <=1 for matchProjectInputGlob) come directly from the hot-path LSP contract.
// @evidence contracts/testing.md#distinguishing-cases Distinguishes owned vs unowned commands, matching vs non-matching globstar/case-sensitive paths, and zero-alloc map lookup vs CommandIDs slice cloning.
// @evidence contracts/testing.md#execution-ownership Pure in-process Go unit test with no subprocesses, sockets, or filesystem access.
func TestProxyOwnsCommandAndGlobAllocGuard(t *testing.T) {
  source := &NativePluginSource{
    commandIDs: []string{"ttsc.lint.fix", "ttsc.format"},
    owners: map[string]NativeLSPPluginEntry{
      "ttsc.lint.fix": {Name: "lint"},
      "ttsc.format":   {Name: "format"},
    },
  }
  proxy := &Proxy{source: source}
  if !proxy.ownsCommand("ttsc.lint.fix") || proxy.ownsCommand("tsgo.unknown") {
    t.Fatal("ownsCommand returned wrong ownership")
  }
  ownsAllocs := testing.AllocsPerRun(100, func() {
    if !proxy.ownsCommand("ttsc.lint.fix") {
      t.Fatal("expected owned command")
    }
    if proxy.ownsCommand("tsgo.unknown") {
      t.Fatal("expected unowned command")
    }
  })
  if ownsAllocs != 0 {
    t.Fatalf("Proxy.ownsCommand allocated %.1f times per call on NativePluginSource, want 0", ownsAllocs)
  }

  pattern := []string{"src", "**", "*.ts"}
  candidate := []string{"src", "a", "b", "c", "index.ts"}
  sensitive := []bool{true, true, true, true, true}
  if !matchProjectInputGlob(pattern, candidate, sensitive) {
    t.Fatal("expected globstar pattern to match candidate")
  }
  if matchProjectInputGlob(pattern, []string{"src", "a", "INDEX.TS"}, sensitive) {
    t.Fatal("expected case-sensitive glob to reject uppercase extension")
  }
  if !matchProjectInputGlob(pattern, []string{"src", "a", "INDEX.TS"}, []bool{true, true, false}) {
    t.Fatal("expected case-insensitive segment to match uppercase extension")
  }
  if matchProjectInputGlob(pattern, []string{"lib", "a", "index.ts"}, sensitive) {
    t.Fatal("expected mismatched prefix not to match")
  }

  globAllocs := testing.AllocsPerRun(100, func() {
    if !matchProjectInputGlob(pattern, candidate, sensitive) {
      t.Fatal("expected match")
    }
  })
  if globAllocs > 1 {
    t.Fatalf("matchProjectInputGlob allocated %.1f times per call, want <= 1", globAllocs)
  }
}
