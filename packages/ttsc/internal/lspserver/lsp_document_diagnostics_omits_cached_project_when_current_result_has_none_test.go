package lspserver

import "testing"

// TestLSPDocumentDiagnosticsOmitsCachedProjectWhenCurrentResultHasNone
// verifies last-good cache state is not presented as a current document-cycle
// project result.
//
// A selected binary that cannot be resolved prevents current publication.
// The result must omit Project while the separately queried snapshot retains
// the seeded diagnostic code. This unit does not exercise JSON parse failure,
// successful publication, a proxy refresh or every cached publication field.
//
//  1. Seed one producer's last-good project publication.
//  2. Make the current document diagnostic invocation fail before publication.
//  3. Assert document diagnostics omit Project while one stale-coded cache entry remains.
//
// @evidence contracts/testing.md#behavioral-verification When the unresolved producer cannot publish a current result, actual Diagnostics returns Project=nil while the separately queried cache snapshot is nonnil and contains exactly one diagnostic with literal code stale. Other cached fields and successful/parse-failure publications are not asserted.
// @evidence contracts/testing.md#independent-expectations Absent Project, nonnil snapshot, one cached diagnostic and its code stale are independent literal state checks.
// @evidence contracts/testing.md#distinguishing-cases The failing run and the seeded cache are the two states that a stale-cache return would conflate.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; refusingPluginProcesses stands for a system without the plugin programs, so it starts no process.
func TestLSPDocumentDiagnosticsOmitsCachedProjectWhenCurrentResultHasNone(
  t *testing.T,
) {
  plugin := NativeLSPPluginEntry{
    Binary: "ttsc-no-such-document-diagnostics-sidecar",
    Name:   "@ttsc/cached",
  }
  source := &NativePluginSource{processes: refusingPluginProcesses(), plugins: []NativeLSPPluginEntry{plugin}}
  source.storeProjectDiagnostics(
    plugin,
    1,
    &LSPProjectDiagnostics{
      URI: "file:///project/tsconfig.json",
      Diagnostics: []LSPDiagnostic{{
        Code:    "stale",
        Message: "stale",
      }},
    },
  )

  got := source.Diagnostics(LSPDocumentVersion{
    URI: "file:///project/src/main.ts",
  })

  if got.Project != nil {
    t.Fatalf("current omitted project result reused cache: %#v", got.Project)
  }
  cached := source.projectDiagnosticsSnapshot()
  if cached == nil || len(cached.Diagnostics) != 1 ||
    cached.Diagnostics[0].Code != "stale" {
    t.Fatalf("last-good cache was not retained: %#v", cached)
  }
}
