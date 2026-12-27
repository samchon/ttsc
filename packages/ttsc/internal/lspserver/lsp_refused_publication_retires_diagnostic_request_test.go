package lspserver

import (
  "errors"
  "io"
  "testing"
)

// TestLSPRefusedPublicationRetiresDiagnosticRequest verifies that the editor
// pump cannot leave an unstarted request behind after a failed write (#3367).
//
//  1. Refuse a compiler publication before its plugin request can start.
//  2. Reserve a newer request during another refusal and require it to survive.
//  3. Accept a subsequent publication and run its plugin request.
//
// @evidence contracts/testing.md#behavioral-verification The proxy writes to a refusing stream, admits a replacement request and runs the callback of an accepted publication.
// @evidence contracts/testing.md#independent-expectations The pump stops on write failure. Only a later request can still own the URI. An unopened document receives no close notification.
// @evidence contracts/testing.md#distinguishing-cases Refusal alone exposes a leak. Replacing the generation during the write detects unconditional cleanup. A successful retry must return a working callback.
// @evidence contracts/testing.md#execution-ownership Go discovers this in-package unit. Stream callbacks control the interleaving without an editor or compiler process.
func TestLSPRefusedPublicationRetiresDiagnosticRequest(t *testing.T) {
  editor := &refusingEditor{refuses: true}
  p := NewProxy(ProxyOptions{EditorOut: editor})
  body := p.publishDiagnosticsBody(stateDocument, nil, nil)
  env := mustParseEnvelope(t, string(body))
  ask, err := p.passUpstreamDiagnostics(env, body)
  if !errors.Is(err, errEditorRefused) || ask != nil || len(p.diagnosticGeneration) != 0 {
    t.Fatalf("refused publication retained a plugin request: callback=%t generations=%d error=%v", ask != nil, len(p.diagnosticGeneration), err)
  }

  var replacement uint64
  p.editorOut = replacingEditor(func() {
    replacement, _ = p.nextDiagnosticsGenerations(stateDocument)
  })
  ask, err = p.passUpstreamDiagnostics(env, body)
  if !errors.Is(err, errEditorRefused) || ask != nil || !p.startDiagnosticsRequest(stateDocument, replacement) {
    t.Fatalf("refusal lost the replacement request: callback=%t generation=%d error=%v", ask != nil, replacement, err)
  }

  p.editorOut = io.Discard
  ask, err = p.passUpstreamDiagnostics(env, body)
  if err != nil || ask == nil || p.startDiagnosticsRequest(stateDocument, replacement) {
    t.Fatalf("retry failed to supersede the replacement: callback=%t error=%v", ask != nil, err)
  }
  ask()
  if len(p.diagnosticGeneration) != 0 {
    t.Fatal("successful retry retained its request after completion")
  }
}

// replacingEditor starts another request while the proxy has released
// document state to write the first request's frame.
type replacingEditor func()

func (replace replacingEditor) Write([]byte) (int, error) {
  replace()
  return 0, errEditorRefused
}
