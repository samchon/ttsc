package driver_test

import (
  "encoding/json"
  "sync"
  "testing"
  "testing/synctest"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

type externalProjectDiagnosticsSource struct {
  stubSource

  mu                sync.Mutex
  externalURI       string
  diagnosticsCalls  int
  invalidated       [][]string
  invalidatedInputs [][]string
  refreshCalls      int
}

type decodedProjectPublication struct {
  URI         string
  Diagnostics []json.RawMessage
}

func (s *externalProjectDiagnosticsSource) ProjectInputMatchesURI(uri string) bool {
  return uri == s.externalURI
}

func (s *externalProjectDiagnosticsSource) RefreshProjectInputs() {
  s.mu.Lock()
  s.refreshCalls++
  s.mu.Unlock()
}

func (s *externalProjectDiagnosticsSource) ProjectDiagnostics() *driver.LSPProjectDiagnostics {
  s.mu.Lock()
  defer s.mu.Unlock()
  s.diagnosticsCalls++
  publication := &driver.LSPProjectDiagnostics{
    URI:         "file:///project/tsconfig.json",
    Diagnostics: []driver.LSPDiagnostic{},
  }
  if s.diagnosticsCalls == 1 {
    publication.Diagnostics = append(
      publication.Diagnostics,
      driver.LSPDiagnostic{
        Code:     "demo/external",
        Source:   "@ttsc/lint",
        Severity: driver.LSPDiagnosticSeverityError,
        Message:  "external input changed",
      },
    )
  }
  return publication
}

func (s *externalProjectDiagnosticsSource) InvalidateResidentProgramsForWatchedChanges(
  changedURIs []string,
  externalURIs []string,
) {
  s.mu.Lock()
  defer s.mu.Unlock()
  s.invalidated = append(s.invalidated, append([]string(nil), changedURIs...))
  s.invalidatedInputs = append(
    s.invalidatedInputs,
    append([]string(nil), externalURIs...),
  )
}

// TestLSPProxyExternalInputRefreshesProjectDiagnosticsWithoutOpenDocument
// Verifies a declared watched-file event schedules replacement project
// diagnostics without borrowing a source-document URI.
//
// The authored created/deleted burst is debounced. Recorded invalidation
// entries carry the external URI, but their count and retained Program effects
// are not asserted. Unrelated events start nothing, however long one waits.
//
//  1. Send one declared external event with no open document and observe it.
//  2. Send a created/deleted burst and assert one empty replacement publication.
//  3. Send unrelated local and remote events and keep contributors quiet.
//
// @evidence contracts/testing.md#behavioral-verification Proxy.Run publishes then clears project findings and ignores unrelated watched events.
// @evidence contracts/testing.md#independent-expectations A stub first-call finding and exact total count two ground replacement and debounce expectations.
// @evidence contracts/testing.md#distinguishing-cases No open document, created/deleted burst, local and remote unrelated events differ; the invalidation-list count is not asserted.
// @evidence contracts/testing.md#execution-ownership Go unit TestLSPProxyExternalInputRefreshesProjectDiagnosticsWithoutOpenDocument in test/driver invokes NewProxy and Proxy.Run on in-memory pipes with injected sources/providers. No installed editor, sidecar or upstream process is launched.
func TestLSPProxyExternalInputRefreshesProjectDiagnosticsWithoutOpenDocument(t *testing.T) {
  synctest.Test(t, verifyExternalInputRefreshesProjectDiagnostics)
}

func verifyExternalInputRefreshesProjectDiagnostics(t *testing.T) {
  const externalURI = "file:///project/docs/spec.md"
  source := &externalProjectDiagnosticsSource{externalURI: externalURI}
  h := newProxyHarness(t, source)

  sendWatchedFileChange(t, h, externalURI)
  first := decodeProjectPublication(t, h.recvEditor())
  if first.URI != "file:///project/tsconfig.json" ||
    len(first.Diagnostics) != 1 {
    t.Fatalf("first project publication = %#v", first)
  }
  var finding struct {
    Code    string `json:"code"`
    Source  string `json:"source"`
    Message string `json:"message"`
  }
  if err := json.Unmarshal(first.Diagnostics[0], &finding); err != nil {
    t.Fatalf("decode project finding: %v", err)
  }
  if finding.Code != "demo/external" || finding.Source != "@ttsc/lint" ||
    finding.Message != "external input changed" {
    t.Fatalf("unexpected first project finding: %#v", finding)
  }

  sendWatchedFileChangeOfType(t, h, externalURI, 1)
  sendWatchedFileChangeOfType(t, h, externalURI, 3)
  cleared := decodeProjectPublication(t, h.recvEditor())
  if cleared.URI != "file:///project/tsconfig.json" ||
    cleared.Diagnostics == nil || len(cleared.Diagnostics) != 0 {
    t.Fatalf("clearing project publication = %#v", cleared)
  }

  source.mu.Lock()
  calls := source.diagnosticsCalls
  invalidated := append([][]string(nil), source.invalidatedInputs...)
  source.mu.Unlock()
  if calls != 2 {
    t.Fatalf("project diagnostics calls = %d, want 2", calls)
  }
  for index, uris := range invalidated {
    if len(uris) != 1 || uris[0] != externalURI {
      t.Fatalf("external invalidation %d = %#v", index, uris)
    }
  }

  sendWatchedFileChange(t, h, "file:///project/README.md")
  sendWatchedFileChange(t, h, "https://example.com/openapi.json")
  h.expectNoEditorFrame()
  source.mu.Lock()
  defer source.mu.Unlock()
  if source.diagnosticsCalls != calls {
    t.Fatalf(
      "unrelated wildcard event ran project diagnostics: %d -> %d",
      calls,
      source.diagnosticsCalls,
    )
  }
}

func sendWatchedFileChange(
  t *testing.T,
  h *proxyHarness,
  uri string,
) {
  sendWatchedFileChangeOfType(t, h, uri, 2)
}

func sendWatchedFileChangeOfType(
  t *testing.T,
  h *proxyHarness,
  uri string,
  changeType int,
) {
  t.Helper()
  body, err := json.Marshal(map[string]any{
    "jsonrpc": "2.0",
    "method":  "workspace/didChangeWatchedFiles",
    "params": map[string]any{
      "changes": []map[string]any{{"uri": uri, "type": changeType}},
    },
  })
  if err != nil {
    t.Fatal(err)
  }
  h.sendEditor(body)
  _ = h.recvUpstream()
}

func decodeProjectPublication(
  t *testing.T,
  body []byte,
) decodedProjectPublication {
  t.Helper()
  var envelope struct {
    Params struct {
      URI         string            `json:"uri"`
      Diagnostics []json.RawMessage `json:"diagnostics"`
    } `json:"params"`
  }
  if err := json.Unmarshal(body, &envelope); err != nil {
    t.Fatalf("decode project publication: %v\n%s", err, body)
  }
  return decodedProjectPublication{
    URI:         envelope.Params.URI,
    Diagnostics: envelope.Params.Diagnostics,
  }
}
