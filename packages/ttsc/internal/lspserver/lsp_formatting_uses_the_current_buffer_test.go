package lspserver

import (
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "reflect"
  "testing"
  "time"
)

type formattingCall struct {
  command    string
  args       []json.RawMessage
  content    string
  hasContent bool
}

type controlledFormatSource struct {
  NullPluginSource
  calls chan formattingCall
  edits chan *LSPWorkspaceEdit
  done  chan struct{}
}

func (source controlledFormatSource) CommandIDs() []string {
  return []string{"ttsc.format.document"}
}

func (source controlledFormatSource) ExecuteCommandWithContent(command string, args []json.RawMessage, content string, hasContent bool) (*LSPWorkspaceEdit, error) {
  select {
  case source.calls <- formattingCall{command, args, content, hasContent}:
  case <-source.done:
    return nil, nil
  }
  select {
  case edit := <-source.edits:
    return edit, nil
  case <-source.done:
    return nil, nil
  }
}

// TestLSPFormattingUsesTheCurrentBuffer verifies the proxy formats the live
// editor buffer and revokes a stale result after another edit.
//
// 1. Open dirty text over different, independently authored disk bytes.
// 2. Require the formatter to receive the live buffer and return target edits.
// 3. Clear the buffer, then supersede a pending request before its reply.
//
// @evidence contracts/testing.md#behavioral-verification The actual proxy receives open, change and formatting envelopes. Its per-instance content executor records supplied bytes and receives controlled edits. Framed replies check the exact projected edit array and stale-result rejection.
// @evidence contracts/testing.md#independent-expectations Distinct disk and buffer strings establish which revision reaches the formatter. Authored target and foreign edits distinguish URI projection. An empty editor buffer remains present and superseded requests return an empty array.
// @evidence contracts/testing.md#distinguishing-cases A dirty nonempty buffer, an empty buffer and an edit before reply cover separate content and generation decisions. Disk bytes must stay unchanged.
// @evidence contracts/testing.md#execution-ownership This discoverable Go proxy unit uses its supported content-executor seam and caller-owned pipe. It does not run the native formatter or certify its output bytes.
func TestLSPFormattingUsesTheCurrentBuffer(t *testing.T) {
  file := filepath.Join(t.TempDir(), "main.ts")
  const disk = "const saved = 999;\n"
  const live = "const live = 1\n"
  if err := os.WriteFile(file, []byte(disk), 0o600); err != nil {
    t.Fatal(err)
  }
  uri := testFileURI(file)
  source := controlledFormatSource{
    calls: make(chan formattingCall), edits: make(chan *LSPWorkspaceEdit), done: make(chan struct{}),
  }
  input, output := io.Pipe()
  proxy := NewProxy(ProxyOptions{EditorOut: output, UpstreamIn: io.Discard, Source: source})
  // Read every frame before the first envelope, so a publication the proxy
  // writes synchronously reaches the frame checks instead of blocking it.
  type response struct {
    body []byte
    err  error
  }
  replies := make(chan response, 16)
  done := make(chan struct{})
  reader := NewFrameReader(input)
  go func() {
    defer close(done)
    for {
      _, body, err := reader.Read()
      replies <- response{body, err}
      if err != nil {
        return
      }
    }
  }()
  t.Cleanup(func() { close(source.done); input.Close(); output.Close(); <-done })
  if handled, err := proxy.handleEditorEnvelope(didOpenEnvelope(uri, live), nil); err != nil || handled {
    t.Fatalf("didOpen forwarding admission = %v, %v", handled, err)
  }
  request := func(id, expected string) {
    t.Helper()
    body := `{"jsonrpc":"2.0","id":` + id + `,"method":"textDocument/formatting","params":{"textDocument":{"uri":` + strconvQuoteJSON(t, uri) + `}}}`
    if handled, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), nil); err != nil || !handled {
      t.Fatalf("formatting admission = %v, %v", handled, err)
    }
    select {
    case call := <-source.calls:
      if call.command != "ttsc.format.document" || len(call.args) != 1 || string(call.args[0]) != strconvQuoteJSON(t, uri) || !call.hasContent || call.content != expected {
        t.Fatalf("formatter did not receive %q from the current buffer: %+v", expected, call)
      }
    case <-time.After(5 * time.Second):
      t.Fatal("formatter did not receive a request")
    }
  }
  status := func(id string, edit *LSPWorkspaceEdit, want []LSPTextEdit) {
    t.Helper()
    select {
    case source.edits <- edit:
    case <-time.After(5 * time.Second):
      t.Fatal("formatter did not accept an edit")
    }
    select {
    case frame := <-replies:
      if frame.err != nil {
        t.Fatal(frame.err)
      }
      env := mustParseEnvelope(t, string(frame.body))
      var edits []LSPTextEdit
      if string(env.ID) != id || json.Unmarshal(env.Result, &edits) != nil || !reflect.DeepEqual(edits, want) {
        t.Fatalf("formatter response = %s, want %v for request %s", frame.body, want, id)
      }
    case <-time.After(5 * time.Second):
      t.Fatal("formatter did not return a response")
    }
  }
  edit := LSPTextEdit{Range: LSPRange{Start: LSPPosition{Character: 14}, End: LSPPosition{Character: 14}}, NewText: ";"}
  reply := &LSPWorkspaceEdit{Changes: map[string][]LSPTextEdit{
    uri: {edit}, "file:///foreign.ts": {{NewText: "foreign"}},
  }}
  request("1", live)
  status("1", reply, []LSPTextEdit{edit})

  change := func(version string, text string) {
    t.Helper()
    body := `{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":` + strconvQuoteJSON(t, uri) + `,"version":` + version + `},"contentChanges":[{"text":` + strconvQuoteJSON(t, text) + `}]}}`
    if handled, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), nil); err != nil || handled {
      t.Fatalf("didChange forwarding admission = %v, %v", handled, err)
    }
  }
  change("2", "")
  request("2", "")
  status("2", nil, []LSPTextEdit{})
  request("3", "")
  change("3", "const newer = 2\n")
  status("3", reply, []LSPTextEdit{})
  if current, err := os.ReadFile(file); err != nil || string(current) != disk {
    t.Fatalf("formatting changed disk: %q, %v", current, err)
  }
}

func strconvQuoteJSON(t *testing.T, text string) string {
  t.Helper()
  raw, err := json.Marshal(text)
  if err != nil {
    t.Fatal(err)
  }
  return string(raw)
}
