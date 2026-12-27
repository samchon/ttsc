package lspserver

import (
  "bytes"
  "context"
  "encoding/json"
  "errors"
  "fmt"
  "testing"
  "testing/synctest"
)

// TestLSPEditGenerationLifetime verifies that edit observations belong to
// pending requests. A closed document needs no permanent counter (#3352).
//
//  1. Edit and close distinct documents. Check the retained URI count.
//  2. Overlap commands around a change to a target missing from the arguments.
//  3. Change nested arguments and unrelated documents while a command runs.
//  4. Cancel local and forwarded requests and reuse their IDs.
//
// @evidence contracts/testing.md#behavioral-verification The proxy receives editor envelopes, invokes a held source and writes JSON-RPC replies. The map count checks retention that replies cannot reveal.
// @evidence contracts/testing.md#independent-expectations An edit requires unchanged arguments and targets. Only the request started after the change may edit the target. Cancellation owes exactly one reply.
// @evidence contracts/testing.md#distinguishing-cases Unknown, closed, saved and unrelated documents separate per-request ownership from a global invalidation. Concurrent requests distinguish independent lifetimes from a shared clear.
// @evidence contracts/testing.md#execution-ownership Go discovers this in-package unit. The source and editor frames stay in memory without a running editor or compiler.
func TestLSPEditGenerationLifetime(t *testing.T) {
  synctest.Test(t, func(t *testing.T) {
    source := &editCommandSource{calls: make(chan chan error)}
    var output bytes.Buffer
    p := NewProxy(ProxyOptions{Source: source, EditorOut: &output})
    for i := range 512 {
      uri := fmt.Sprintf("file:///generated/%d.ts", i)
      p.rememberOpenDocument(uri)
      p.markDocumentDirtyURI(uri, nil)
      p.markDocumentClean(uri)
      p.clearDocumentDiagnostics(uri)
    }
    if len(p.documentGeneration) != 0 {
      t.Fatalf("closed documents retained edit generations: %d", len(p.documentGeneration))
    }

    send := func(body string) {
      t.Helper()
      if _, err := p.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); err != nil {
        t.Fatal(err)
      }
    }
    retired := func() {
      t.Helper()
      synctest.Wait()
      if len(p.documentGeneration) != 0 {
        t.Errorf("completed requests retained %d edit observations", len(p.documentGeneration))
      }
    }
    command := func(id int, args string) chan error {
      t.Helper()
      send(fmt.Sprintf(`{"jsonrpc":"2.0","id":%d,"method":"workspace/executeCommand","params":{"command":"ttsc.format.document","arguments":%s}}`, id, args))
      return <-source.calls
    }
    result := func(id int, want string) {
      t.Helper()
      synctest.Wait()
      frames := stateFrames(t, &output)
      if len(frames) != 1 || string(frames[0].ID) != fmt.Sprint(id) {
        t.Fatalf("expected one reply to %d: %s", id, &output)
      }
      frame := frames[0]
      got := string(frame.Result)
      if frame.IsErrorResponse() {
        got = "error"
      } else if bytes.Contains(frame.Result, []byte(`"formatted"`)) {
        got = "edit"
      }
      if got != want {
        t.Errorf("request %d returned %s, want %s", id, &output, want)
      }
      output.Reset()
    }
    const args = `[{"nested":["file:///input.ts"]}]`
    first := command(1, args)
    send(stateClose)
    second := command(2, args)
    p.clearDocumentDiagnostics("file:///elsewhere.ts")
    first <- nil
    result(1, "null")
    second <- nil
    result(2, "edit")
    retired()

    for _, row := range []struct {
      uri, args string
      fail      bool
      want      string
    }{
      {"file:///input.ts", args, false, "null"},
      {"file:///input.ts", args, true, "null"},
      {"file:///elsewhere.ts", args, true, "error"},
      {"file:///elsewhere.ts", "[]", true, "null"},
      {stateDocument, args, false, "null"},
    } {
      call := command(3, row.args)
      p.markDocumentDirtyURI(row.uri, nil)
      p.markDocumentClean(row.uri)
      if row.fail {
        call <- errors.New("failed")
      } else {
        call <- nil
      }
      result(3, row.want)
      retired()
    }

    p.markDocumentDirtyURI(stateDocument, nil)
    call := command(4, args)
    p.markDocumentClean(stateDocument)
    call <- nil
    result(4, "null")
    retired()
    p.markDocumentDirtyURI("file:///input.ts", nil)
    send(`{"jsonrpc":"2.0","id":5,"method":"workspace/executeCommand","params":{"command":"ttsc.format.document","arguments":` + args + `}}`)
    result(5, "null")
    p.clearDocumentDiagnostics("file:///input.ts")
    retired()

    const cancel = `{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":7}}`
    cancelled := command(7, args)
    send(cancel)
    result(7, "error")
    retired()
    current := command(7, args)
    cancelled <- nil
    synctest.Wait()
    send(stateClose)
    current <- nil
    result(7, "null")
    retired()

    send(stateFormatting)
    format := <-source.calls
    send(stateClose)
    format <- nil
    result(7, "[]")
    retired()

    const action = `{"jsonrpc":"2.0","id":7,"method":"textDocument/codeAction","params":{"textDocument":{"uri":"` + stateDocument + `"},"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"context":{"diagnostics":[]}}}`
    send(action)
    send(cancel)
    retired()
    send(action)
    send(stateClose)
    const response = `{"jsonrpc":"2.0","id":7,"result":[]}`
    if body := p.augmentUpstream(mustParseEnvelope(t, response), []byte(response)); body != nil {
      t.Fatalf("forwarded request lost its answer: %s", body)
    }
    result(7, "[]")
    retired()
    send(action)
    if body := p.augmentUpstream(mustParseEnvelope(t, response), []byte(response)); body != nil {
      t.Fatalf("fresh action passed through: %s", body)
    }
    synctest.Wait()
    frames := stateFrames(t, &output)
    if len(frames) != 1 || !bytes.Contains(frames[0].Result, []byte(stateDocument)) {
      t.Fatalf("fresh actions were not delivered: %s", &output)
    }
    retired()
  })
}

// editCommandSource defers the decision to return an edit or a failure.
type editCommandSource struct {
  stateSource
  calls chan chan error
}

func (s *editCommandSource) executeCommandFor(_ context.Context, _ string, _ []json.RawMessage, _ string, _ bool) (*LSPWorkspaceEdit, error) {
  answer := make(chan error)
  s.calls <- answer
  if err := <-answer; err != nil {
    return nil, err
  }
  return &LSPWorkspaceEdit{Changes: map[string][]LSPTextEdit{stateDocument: {{NewText: "formatted"}}}}, nil
}
