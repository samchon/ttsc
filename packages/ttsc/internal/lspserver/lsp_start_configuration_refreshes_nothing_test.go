package lspserver

import (
  "io"
  "testing"
)

// startConfigurationSource counts both requests a settings change asks for.
type startConfigurationSource struct {
  refreshCountingSource
  inputs int
}

func (s *startConfigurationSource) RefreshProjectInputs() { s.inputs++ }

// TestLSPStartConfigurationRefreshesNothing verifies the settings an editor
// sends right after the start ask the plugins for nothing, and that a later
// change of the settings does.
//
// VS Code sends its section once at the start. The hints and the project inputs
// the session had just asked for were then asked for again.
//
//  1. Send the settings behind `initialized`, with the messages an editor may
//     send in between, and require no request.
//  2. Send them again and require one request of each kind.
//  3. Send the first settings after a message that can follow a change, without
//     settings, and without `initialized`, and require one request of each kind.
//
// @evidence contracts/testing.md#behavioral-verification The real handler receives the messages of a session start, and the source counts what it is asked for.
// @evidence contracts/testing.md#independent-expectations No request at the start and one of each kind per change are literals.
// @evidence contracts/testing.md#distinguishing-cases Every row that must refresh differs from the start in one message or one member.
// @evidence contracts/testing.md#execution-ownership In-package Go unit on discarded streams; it starts no process.
func TestLSPStartConfigurationRefreshesNothing(t *testing.T) {
  const (
    initialize  = `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{}}`
    initialized = `{"jsonrpc":"2.0","method":"initialized","params":{}}`
    settings    = `{"jsonrpc":"2.0","method":"workspace/didChangeConfiguration","params":{"settings":{"ttsc":{"serverPath":""}}}}`
    opened      = `{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":"untitled:a.ts","version":1,"text":"let a;"}}}`
    changed     = `{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":"untitled:a.ts","version":2},"contentChanges":[{"text":"let b;"}]}}`
    trace       = `{"jsonrpc":"2.0","method":"$/setTrace","params":{"value":"off"}}`
    cancel      = `{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":2}}`
    answer      = `{"jsonrpc":"2.0","id":"ts1","result":null}`
    hover       = `{"jsonrpc":"2.0","id":2,"method":"textDocument/hover","params":{}}`
  )
  for _, row := range []struct {
    name     string
    messages []string
    asked    int
  }{
    {"start", []string{initialize, initialized, settings}, 0},
    {"start with open documents", []string{initialize, initialized, trace, opened, answer, settings}, 0},
    {"a change after the start", []string{initialize, initialized, settings, settings}, 1},
    {"two changes after the start", []string{initialize, initialized, settings, opened, settings, settings}, 2},
    {"after an edit", []string{initialize, initialized, opened, changed, settings}, 1},
    {"after a request", []string{initialize, initialized, hover, settings}, 1},
    {"after a cancellation", []string{initialize, initialized, cancel, settings}, 1},
    {"null settings", []string{initialize, initialized, `{"jsonrpc":"2.0","method":"workspace/didChangeConfiguration","params":{"settings": null }}`}, 1},
    {"no settings", []string{initialize, initialized, `{"jsonrpc":"2.0","method":"workspace/didChangeConfiguration","params":{}}`}, 1},
    {"no parameters", []string{initialize, initialized, `{"jsonrpc":"2.0","method":"workspace/didChangeConfiguration"}`}, 1},
    {"before the start", []string{initialize, settings}, 1},
  } {
    source := &startConfigurationSource{}
    proxy := NewProxy(ProxyOptions{EditorOut: io.Discard, UpstreamIn: io.Discard, Source: source})
    for _, message := range row.messages {
      if _, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, message), []byte(message)); err != nil {
        t.Fatalf("%s: %v", row.name, err)
      }
    }
    if hints := int(source.refreshes.Load()); hints != row.asked || source.inputs != row.asked {
      t.Errorf("%s asked for hints %d times and for inputs %d times, want %d of each", row.name, hints, source.inputs, row.asked)
    }
  }
}
