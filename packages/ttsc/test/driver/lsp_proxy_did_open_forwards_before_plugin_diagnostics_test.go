package driver_test

import (
  "fmt"
  "testing"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLSPProxyDidOpenForwardsBeforePluginDiagnostics Verifies that didOpen reaches upstream while its diagnostics callback remains blocked.
//
// The callback stays blocked until the test ends, so arrival alone proves the order; plugin publication is not checked.
//
// 1. Configure a source whose Diagnostics blocks.
// 2. Send `textDocument/didOpen` from the editor.
// 3. Assert upstream receives the notification while the callback is held.
//
// @evidence contracts/testing.md#behavioral-verification didOpen reaches upstream while its diagnostics callback remains blocked.
// @evidence contracts/testing.md#independent-expectations The authored notification must be forwarded before the channel-blocked callback can finish.
// @evidence contracts/testing.md#distinguishing-cases A callback that is never released separates forwarding before it from forwarding after it.
// @evidence contracts/testing.md#execution-ownership A channel-controlled Go source and io.Pipe proxy execute the ordering case; deferred release unblocks cleanup. Go discovers TestLSPProxyDidOpenForwardsBeforePluginDiagnostics under ./test/driver.
func TestLSPProxyDidOpenForwardsBeforePluginDiagnostics(t *testing.T) {
  release := make(chan struct{})
  started := make(chan struct{}, 1)
  source := &stubSource{
    diagnosticsFor: func(driver.LSPDocumentVersion) []driver.LSPDiagnostic {
      select {
      case started <- struct{}{}:
      default:
      }
      <-release
      return []driver.LSPDiagnostic{{Message: "plugin"}}
    },
  }
  h := newProxyHarness(t, source)
  defer close(release)

  uri := writeLSPDiskFile(t, "export {};")
  didOpen := []byte(fmt.Sprintf(`{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":%q,"version":1,"languageId":"typescript","text":"export {};"}}}`, uri))
  h.sendEditor(didOpen)
  // The callback ends only when this test does, so a notification that waited
  // for it could never arrive.
  if got := h.recvUpstream(); string(got) != string(didOpen) {
    t.Fatalf("upstream didOpen mismatch:\n%s", got)
  }
  select {
  case <-started:
  case <-time.After(2 * time.Second):
    t.Fatal("diagnostics callback did not enter the unreleased boundary")
  }
}
