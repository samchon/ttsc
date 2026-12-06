package lspserver

import (
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "reflect"
  "sync/atomic"
  "testing"
  "time"
)

type savedDiagnosticProducer struct {
  NullPluginSource
  calls atomic.Int32
}

func (p *savedDiagnosticProducer) Diagnostics(LSPDocumentVersion) LSPDiagnosticsResult {
  p.calls.Add(1)
  return LSPDiagnosticsResult{Document: []LSPDiagnostic{{
    Code: "no-var", Severity: LSPDiagnosticSeverityError, Source: "@ttsc/lint",
    Message: "Unexpected var, use let or const instead.",
    Range:   LSPRange{Start: LSPPosition{}, End: LSPPosition{Character: 3}},
  }}}
}

// TestLSPDirtyEditClearsAndSaveRepublishesDiagnostics verifies the editor proxy
// suppresses a disk-based plugin finding while the editor buffer differs.
//
//  1. Open matching disk bytes and read the first diagnostic publication.
//  2. Append an unsaved line and require empty diagnostics with no new producer call.
//  3. Save that version and require the unchanged finding to return once: the
//     next edit's publication must be the following frame.
//
// @evidence contracts/testing.md#behavioral-verification Actual proxy didOpen, didChange and didSave handlers publish frames through an owned pipe. Versioned output and the explicitly supplied producer's invocation count distinguish dirty suppression from rerunning a plugin on unchanged disk.
// @evidence contracts/testing.md#independent-expectations The producer's authored message, code and three-character range are expected wire values; an unrelated append leaves its finding intact. The unsaved phase must publish an empty array to withdraw the prior finding.
// @evidence contracts/testing.md#distinguishing-cases Clean open, dirty edit and saved edit each have explicit output and call-count observations; the following dirty edit's publication must immediately follow the save publication. The test covers publication policy; lint semantics and native plugin selection stay with their respective owners.
// @evidence contracts/testing.md#execution-ownership This discoverable Go unit supplies a PluginSource to the actual proxy and owns the document and pipe. No CLI, running upstream compiler or native sidecar is used.
func TestLSPDirtyEditClearsAndSaveRepublishesDiagnostics(t *testing.T) {
  source := filepath.Join(t.TempDir(), "main.ts")
  const original = "var legacy = 1;\n"
  const appended = "export {};\n"
  if err := os.WriteFile(source, []byte(original), 0o600); err != nil {
    t.Fatal(err)
  }
  uri := testFileURI(source)
  producer := &savedDiagnosticProducer{}
  input, output := io.Pipe()
  t.Cleanup(func() { output.Close(); input.Close() })
  proxy := NewProxy(ProxyOptions{EditorOut: output, UpstreamIn: io.Discard, Source: producer})
  reader := NewFrameReader(input)
  type frameResult struct {
    body []byte
    err  error
  }
  // Drain every frame, so an unexpected publication is observed instead of
  // blocking the proxy's writer.
  frames := make(chan frameResult, 16)
  done := make(chan struct{})
  go func() {
    defer close(done)
    for {
      _, body, err := reader.Read()
      frames <- frameResult{body, err}
      if err != nil {
        return
      }
    }
  }()
  t.Cleanup(func() { input.Close(); <-done })
  handle := func(env Envelope) {
    t.Helper()
    if handled, err := proxy.handleEditorEnvelope(env, nil); err != nil || handled {
      t.Fatalf("%s forwarding admission = %v, %v", env.Method, handled, err)
    }
  }
  publish := func(version int, want []LSPDiagnostic, calls int32) {
    t.Helper()
    select {
    case frame := <-frames:
      if frame.err != nil {
        t.Fatal(frame.err)
      }
      env := mustParseEnvelope(t, string(frame.body))
      var params struct {
        URI         string          `json:"uri"`
        Version     int             `json:"version"`
        Diagnostics []LSPDiagnostic `json:"diagnostics"`
      }
      if err := json.Unmarshal(env.Params, &params); err != nil {
        t.Fatal(err)
      }
      if env.Method != methodPublishDiagnostics || params.URI != uri || params.Version != version || !reflect.DeepEqual(params.Diagnostics, want) {
        t.Fatalf("unexpected publication for version %d: %s", version, frame.body)
      }
      if got := producer.calls.Load(); got != calls {
        t.Errorf("producer calls for version %d = %d, want %d", version, got, calls)
      }
    case <-time.After(5 * time.Second):
      t.Fatalf("missing publication for version %d", version)
    }
  }
  notify := func(method string, values any) {
    t.Helper()
    raw, err := json.Marshal(values)
    if err != nil {
      t.Fatal(err)
    }
    handle(Envelope{JSONRPC: "2.0", Method: method, Params: raw})
  }
  finding := []LSPDiagnostic{{
    Code: "no-var", Severity: 1, Source: "@ttsc/lint",
    Message: "Unexpected var, use let or const instead.",
    Range:   LSPRange{Start: LSPPosition{}, End: LSPPosition{Character: 3}},
  }}

  handle(didOpenEnvelope(uri, original))
  publish(1, finding, 1)
  document := map[string]any{"uri": uri, "version": 2}
  notify(methodDidChange, map[string]any{
    "textDocument":   document,
    "contentChanges": []map[string]string{{"text": original + appended}},
  })
  publish(2, []LSPDiagnostic{}, 1)
  if disk, err := os.ReadFile(source); err != nil || string(disk) != original {
    t.Fatalf("unsaved edit wrote disk: %q, %v", disk, err)
  }
  if err := os.WriteFile(source, []byte(original+appended), 0o600); err != nil {
    t.Fatal(err)
  }
  notify(methodDidSave, map[string]any{"textDocument": document})
  publish(2, finding, 2)
  // A later edit supersedes any pending publication of version 2, so a
  // duplicate save publication can only appear before this frame.
  notify(methodDidChange, map[string]any{
    "textDocument":   map[string]any{"uri": uri, "version": 3},
    "contentChanges": []map[string]string{{"text": original}},
  })
  publish(3, []LSPDiagnostic{}, 2)
}
