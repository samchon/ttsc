package lspserver

import (
  "bytes"
  "fmt"
  "strings"
  "testing"
)

// TestLSPDiagnosticGenerationLifetime verifies that revoking an answer needs
// no permanent record of a deleted URI, even across request issuers (#3346).
//
//  1. Report unseen deletions and finish an unopened compiler publication.
//  2. Delete a file during its first request and ask again after reopening.
//  3. Revoke a following request and let a direct request supersede another.
//  4. Check the displayed findings and retained keys after an edit and close.
//
// @evidence contracts/testing.md#behavioral-verification A Proxy handles watched deletions and compiler publications. Its request issuers supply answers to the production admission and frame writers.
// @evidence contracts/testing.md#independent-expectations No document owns the unseen names. Only the latest live request can emit the literal finding, even before the first publication.
// @evidence contracts/testing.md#distinguishing-cases The same URI crosses deletion, close, reopening, both request orders, an intervening state change and an unsaved edit. Empty compiler frames with and without versions exercise different guards.
// @evidence contracts/testing.md#execution-ownership Go discovers this in-package unit. In-memory frames and the default empty source require no file, process or editor.
func TestLSPDiagnosticGenerationLifetime(t *testing.T) {
  var output bytes.Buffer
  p := NewProxy(ProxyOptions{EditorOut: &output})
  var changes []string
  for i := range 512 {
    changes = append(changes, fmt.Sprintf(`{"uri":"file:///generated/%d.txt","type":3}`, i))
  }
  if err := p.invalidateForWatchedFileChanges(Envelope{Params: []byte(`{"changes":[` + strings.Join(changes, ",") + `]}`)}); err != nil {
    t.Fatal(err)
  }
  if len(p.diagnosticGeneration) != 0 {
    t.Fatalf("unseen deletions retained diagnostic generations: %d", len(p.diagnosticGeneration))
  }

  const uri = "file:///generated/current.txt"
  compiler := func(version *int) func() {
    t.Helper()
    body := p.publishDiagnosticsBody(uri, version, nil)
    ask, err := p.passUpstreamDiagnostics(mustParseEnvelope(t, string(body)), body)
    if err != nil || ask == nil {
      t.Fatalf("compiler publication: %v", err)
    }
    output.Reset()
    return ask
  }
  answer := func(generation uint64, want bool) {
    t.Helper()
    output.Reset()
    if err := p.writePluginDiagnosticsIfCurrent(uri, nil, false, generation, stateFindings); err != nil {
      t.Fatal(err)
    }
    if (output.Len() != 0) != want {
      t.Fatalf("generation %d: got %q, want publication %t", generation, &output, want)
    }
  }
  version := 1
  compiler(&version)()
  if p.upstreamDiagnostics[uri].version == nil {
    t.Fatal("lost the version of an empty compiler publication")
  }
  compiler(nil)()
  if len(p.diagnosticGeneration)+len(p.pluginDiagnostics)+len(p.upstreamDiagnostics) != 0 {
    t.Fatal("retained an empty publication for an unopened document")
  }

  p.rememberOpenDocument(uri)
  first, _ := p.nextDiagnosticsGenerations(uri)
  if !p.startDiagnosticsRequest(uri, first) {
    t.Fatal("first request declined")
  }
  if err := p.withdrawPluginDiagnosticsForDeletedDocument(uri); err != nil {
    t.Fatal(err)
  }
  if len(p.diagnosticGeneration) != 0 || p.startDiagnosticsRequest(uri, first) {
    t.Fatal("deleted request survived withdrawal")
  }
  answer(first, false)
  p.clearDocumentDiagnostics(uri)
  p.rememberOpenDocument(uri)
  p.movePluginState()
  afterOpen, _ := p.nextFollowingDocument()
  if afterOpen.uri != uri || !p.startDiagnosticsRequest(uri, afterOpen.generation) {
    t.Fatal("missing following request after reopening")
  }
  answer(first, false)
  answer(afterOpen.generation, true)
  p.movePluginState()
  answer(afterOpen.generation, false)

  following, _ := p.nextFollowingDocument()
  if following.uri != uri || !p.startDiagnosticsRequest(uri, following.generation) {
    t.Fatal("missing request for the next state")
  }
  current, _ := p.nextDiagnosticsGenerations(uri)
  p.movePluginState()
  answer(following.generation, false)
  answer(current, true)
  p.markDocumentDirtyURI(uri, nil)
  if len(p.diagnosticGeneration) != 0 {
    t.Fatal("dirty edit retained a diagnostic generation")
  }
  p.markDocumentClean(uri)
  pending, _ := p.nextDiagnosticsGenerations(uri)
  p.clearDocumentDiagnostics(uri)
  if len(p.diagnosticGeneration) != 0 {
    t.Fatal("close retained a diagnostic generation")
  }
  answer(pending, false)
}
