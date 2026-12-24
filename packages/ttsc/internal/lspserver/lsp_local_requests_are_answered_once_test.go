package lspserver

import (
  "bytes"
  "context"
  "encoding/json"
  "errors"
  "io"
  "slices"
  "testing"
  "testing/synctest"
)

// TestLSPLocalRequestsAreAnsweredOnce verifies the bookkeeping of a request that
// the proxy answers itself: one reply for each request, whatever the editor does
// with its id, and a plugin that hears of a cancellation.
//
// An editor may use an id again once it was answered, and a cancelled plugin
// call may still be running then. A second reply to one id, or the late answer
// of one request sent for another, corrupts the editor's own table.
//
//  1. Start a request, cancel it, and require the end of its context.
//  2. Start another one under the same id while the first plugin call still
//     runs, end the first call, and require no reply from it.
//     End the second call and require its reply.
//  3. Cancel the id once more and require silence.
//  4. Require that only a formatting hands a source the text of the buffer.
//
// @evidence contracts/testing.md#behavioral-verification The real proxy routes the envelopes and writes the frames that are compared.
// @evidence contracts/testing.md#independent-expectations The reply table is a literal of LSP's rule of one reply per request, and -32800 is its RequestCancelled.
// @evidence contracts/testing.md#distinguishing-cases A command, a formatting and a code action share the steps; the reused id separates an identity check from a mere presence check.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; the plugin is a source value and no process starts.
func TestLSPLocalRequestsAreAnsweredOnce(t *testing.T) {
  for _, row := range []struct{ name, method, params string }{
    {"command", methodExecuteCommand, `{"command":"ttsc.fake.fix","arguments":[]}`},
    {"formatting", methodFormatting, `{"textDocument":{"uri":"file:///a.ts"}}`},
    {"code action", methodCodeAction, `{"textDocument":{"uri":"file:///a.ts"},"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"context":{"diagnostics":[],"only":["source.fixAll.ttsc"]}}`},
  } {
    t.Run(row.name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        source := &heldRequestSource{calls: make(chan heldRequest)}
        output := &bytes.Buffer{}
        proxy := NewProxy(ProxyOptions{EditorOut: output, UpstreamIn: io.Discard, Source: source})
        send := func(body string, local bool) {
          t.Helper()
          if handled, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); err != nil || handled != local {
            t.Fatalf("%s was handled locally %t, %v", body, handled, err)
          }
        }
        request := `{"jsonrpc":"2.0","id":7,"method":"` + row.method + `","params":` + row.params + `}`
        cancel := `{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":7}}`
        replies := func(step string, codes ...int) {
          t.Helper()
          synctest.Wait()
          if got := localReplyCodes(t, output.Bytes()); !slices.Equal(got, codes) {
            t.Fatalf("%s: replies to request 7 carry the error codes %v, want %v", step, got, codes)
          }
        }

        send(request, true)
        first := <-source.calls
        if first.request.Err() != nil {
          t.Fatal("a live request reached the plugin as cancelled")
        }
        send(cancel, false)
        if first.request.Err() == nil {
          t.Fatal("the plugin did not hear of the cancellation")
        }
        replies("cancelled", lspRequestCancelled)

        send(request, true)
        second := <-source.calls
        close(first.answer)
        replies("the cancelled call ended late", lspRequestCancelled)
        if second.request.Err() != nil {
          t.Fatal("the late end of one request cancelled the next one")
        }
        close(second.answer)
        replies("answered", lspRequestCancelled, 0)
        send(cancel, false)
        replies("cancelled after its answer", lspRequestCancelled, 0)
      })
    })
  }

  t.Run("content", func(t *testing.T) {
    source := &contentRequestSource{}
    proxy := NewProxy(ProxyOptions{EditorOut: io.Discard, UpstreamIn: io.Discard, Source: source})
    for _, buffered := range []bool{false, true} {
      if _, err := proxy.sourceExecuteCommand(t.Context(), "ttsc.fake.fix", nil, buffered, "text", true); err != nil {
        t.Fatal(err)
      }
    }
    ended, cancel := context.WithCancel(t.Context())
    cancel()
    if _, err := proxy.sourceExecuteCommand(ended, "ttsc.fake.fix", nil, true, "text", true); !errors.Is(err, context.Canceled) {
      t.Fatalf("a cancelled command returned %v", err)
    }
    if !slices.Equal(source.asked, []string{"disk", "buffer text"}) {
      t.Fatalf("the source was asked for %q", source.asked)
    }
  })
}

// heldRequest is one plugin call that ends when answer is closed.
type heldRequest struct {
  request context.Context
  answer  chan struct{}
}

type heldRequestSource struct {
  NullPluginSource
  calls chan heldRequest
}

func (source *heldRequestSource) CommandIDs() []string {
  return []string{"ttsc.fake.fix", formatDocumentCommand}
}

func (source *heldRequestSource) hold(request context.Context) {
  call := heldRequest{request, make(chan struct{})}
  source.calls <- call
  <-call.answer
}

func (source *heldRequestSource) codeActionsFor(request context.Context, _ string, _ LSPRange, _ LSPCodeActionContext) []LSPCodeAction {
  source.hold(request)
  return nil
}

func (source *heldRequestSource) executeCommandFor(request context.Context, _ string, _ []json.RawMessage, _ string, _ bool) (*LSPWorkspaceEdit, error) {
  source.hold(request)
  return nil, nil
}

type contentRequestSource struct {
  NullPluginSource
  asked []string
}

func (source *contentRequestSource) ExecuteCommand(string, []json.RawMessage) (*LSPWorkspaceEdit, error) {
  source.asked = append(source.asked, "disk")
  return nil, nil
}

func (source *contentRequestSource) ExecuteCommandWithContent(_ string, _ []json.RawMessage, content string, _ bool) (*LSPWorkspaceEdit, error) {
  source.asked = append(source.asked, "buffer "+content)
  return nil, nil
}

type localReplyError struct {
  Code int `json:"code"`
}

// localReplyCodes lists the error code of every frame, 0 for a result. Each one
// has to be a reply to request 7.
func localReplyCodes(t *testing.T, frames []byte) []int {
  t.Helper()
  codes := []int{}
  reader := NewFrameReader(bytes.NewReader(frames))
  for {
    _, body, err := reader.Read()
    if errors.Is(err, ErrFrameClosed) {
      return codes
    }
    if err != nil {
      t.Fatal(err)
    }
    var reply struct {
      ID    int              `json:"id"`
      Error *localReplyError `json:"error"`
    }
    if err := json.Unmarshal(body, &reply); err != nil || reply.ID != 7 {
      t.Fatalf("the editor received %s: %v", body, err)
    }
    if reply.Error == nil {
      codes = append(codes, 0)
    } else {
      codes = append(codes, reply.Error.Code)
    }
  }
}
