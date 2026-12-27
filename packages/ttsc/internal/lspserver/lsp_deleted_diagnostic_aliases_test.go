package lspserver

import (
  "bytes"
  "encoding/json"
  "testing"
)

// TestLSPDeletedDiagnosticAliases verifies that a deletion reaches unopened
// documents even when the watcher and compiler encode their names differently.
//
//  1. Publish two spellings and leave a third request unanswered.
//  2. Delete the file twice through another spelling in a mixed batch.
//  3. Check each clear and deliver the pending answers after deletion.
//
// @evidence contracts/testing.md#behavioral-verification The proxy accepts compiler frames, publishes plugin findings, processes a watcher batch and decides whether to write each late answer.
// @evidence contracts/testing.md#independent-expectations Literal URIs and messages specify the two clear frames and the one surviving publication.
// @evidence contracts/testing.md#distinguishing-cases Escapes and localhost spellings identify one file. An adjacent file changes without deletion. One alias has no displayed findings.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the proxy with in-memory frames. It starts no compiler, editor or sidecar.
func TestLSPDeletedDiagnosticAliases(t *testing.T) {
  const (
    shown   = "file:///generated/current.ts"
    twin    = "file://LOCALHOST/generated/current.ts"
    pending = "file:///generated/curr%65nt.ts"
    other   = "file:///generated/current2.ts"
  )
  var output bytes.Buffer
  p := NewProxy(ProxyOptions{EditorOut: &output})
  answer := func(uri string, generation uint64) {
    t.Helper()
    if err := p.writePluginDiagnosticsIfCurrent(uri, nil, false, generation, stateFindings); err != nil {
      t.Fatal(err)
    }
  }
  for _, uri := range []string{shown, twin, other} {
    body := p.publishDiagnosticsBody(uri, nil, []json.RawMessage{json.RawMessage(`{"message":"compiler"}`)})
    ask, err := p.passUpstreamDiagnostics(mustParseEnvelope(t, string(body)), body)
    if err != nil || ask == nil {
      t.Fatalf("compiler publication for %s: %v", uri, err)
    }
    answer(uri, p.diagnosticGeneration[uri])
  }
  if len(stateFrames(t, &output)) != 6 {
    t.Fatal("expected a compiler and plugin publication per displayed URI")
  }
  first, _ := p.nextDiagnosticsGenerations(pending)
  next, _ := p.nextDiagnosticsGenerations(shown)
  retained, _ := p.nextDiagnosticsGenerations(other)
  output.Reset()
  if err := p.invalidateForWatchedFileChanges(Envelope{Params: []byte(`{"changes":[
    {"uri":"file://localhost/generated/%63urrent.ts","type":3},
    {"uri":"file:///generated/current2.ts","type":2},
    {"uri":"file://localhost/generated/%63urrent.ts","type":3}
  ]}`)}); err != nil {
    t.Fatal(err)
  }
  if p.startDiagnosticsRequest(pending, first) || p.startDiagnosticsRequest(shown, next) {
    t.Error("an alias request survived the watched deletion")
  }
  frames := stateFrames(t, &output)
  if len(frames) != 2 {
    t.Errorf("expected one clear per displayed alias, got %d", len(frames))
  }
  expected := map[string]bool{shown: true, twin: true}
  for _, frame := range frames {
    var published publishedDiagnostics
    if err := json.Unmarshal(frame.Params, &published); err != nil {
      t.Fatal(err)
    }
    if frame.Method != methodPublishDiagnostics || !expected[published.URI] ||
      len(published.Diagnostics) != 1 || published.Diagnostics[0].Message != "compiler" {
      t.Errorf("unexpected alias clear: %s", frame.Params)
    }
    delete(expected, published.URI)
  }
  output.Reset()
  answer(pending, first)
  answer(shown, next)
  if output.Len() != 0 {
    t.Error("a late alias answer restored deleted findings")
  }
  if len(p.pluginDiagnostics) != 1 || len(p.pluginDiagnostics[other].diagnostics) != 1 ||
    len(p.upstreamDiagnostics) != 3 || len(p.diagnosticGeneration) != 1 {
    t.Error("the batch did not preserve exactly the unrelated plugin state and compiler diagnostics")
  }
  output.Reset()
  answer(other, retained)
  if len(stateFrames(t, &output)) != 1 {
    t.Fatal("the adjacent document lost its pending publication")
  }
}
