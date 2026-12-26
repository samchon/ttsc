package lspserver

import (
  "bytes"
  "encoding/json"
  "errors"
  "fmt"
  "os"
  "path/filepath"
  "testing"
  "testing/synctest"
  "time"
)

// TestLSPWatchedEditLifetime verifies that a disk edit cannot outlive the
// file it describes, even when the target first appears in the reply (#3376).
//
//  1. Hold commands across watched changes to arguments and unknown targets.
//  2. Restore saved bytes and timestamps after a reported external change.
//  3. Compare a disk formatter with one formatting the live buffer.
//  4. Deliver upstream actions after deletion and check their exact result.
//
// @evidence contracts/testing.md#behavioral-verification A proxy handles editor requests and watcher notifications while a source holds replies. Assertions inspect frames and released observations.
// @evidence contracts/testing.md#independent-expectations An edit computed against replaced disk text has no valid range. A live buffer and the compiler's own actions still belong to their respective owners.
// @evidence contracts/testing.md#distinguishing-cases Repeated save notifications contrast with a return to the same bytes and timestamp after an intervening change. Mixed batches exercise a later saved path after the first refresh trigger. Creation, deletion, unreadable reports and unrelated paths distinguish local and global invalidation.
// @evidence contracts/testing.md#execution-ownership Go discovers this in-package unit. The save uses a temporary file. Frames and plugin calls stay in memory.
func TestLSPWatchedEditLifetime(t *testing.T) {
  saved := filepath.Join(t.TempDir(), "saved.ts")
  synctest.Test(t, func(t *testing.T) {
    source := &editCommandSource{calls: make(chan chan error)}
    var output bytes.Buffer
    p := NewProxy(ProxyOptions{Source: source, EditorOut: &output})
    send := func(body string) {
      t.Helper()
      if _, err := p.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); err != nil {
        t.Fatal(err)
      }
    }
    watch := func(changes string) {
      t.Helper()
      send(`{"jsonrpc":"2.0","method":"workspace/didChangeWatchedFiles","params":{"changes":` + changes + `}}`)
    }
    event := func(uri string, kind int) string {
      return fmt.Sprintf(`[{"uri":%q,"type":%d}]`, uri, kind)
    }
    command := func(input string) chan error {
      t.Helper()
      send(fmt.Sprintf(`{"jsonrpc":"2.0","id":7,"method":"workspace/executeCommand","params":{"command":"ttsc.format.document","arguments":[{"nested":[%q]}]}}`, input))
      return <-source.calls
    }
    check := func(label, want string) {
      t.Helper()
      synctest.Wait()
      frames := stateFrames(t, &output)
      if len(frames) != 1 || string(frames[0].ID) != "7" || frames[0].IsErrorResponse() {
        t.Fatalf("%s returned unexpected frames: %s", label, &output)
      }
      got := string(frames[0].Result)
      if bytes.Contains(frames[0].Result, []byte(`"formatted"`)) {
        got = "edit"
      }
      if got != want {
        t.Errorf("%s returned stale %s, want %s", label, got, want)
      }
      if len(p.documentGeneration) != 0 {
        t.Errorf("%s retained edit observations", label)
      }
      output.Reset()
    }

    const input = "file:///input.ts"
    for _, kind := range []int{3, 1, 2} {
      reply := command(input)
      watch(event(stateDocument, kind))
      reply <- nil
      check("watched target", "null")
    }
    send(`{"jsonrpc":"2.0","id":8,"method":"workspace/executeCommand","params":{"command":"ttsc.format.document","arguments":[]}}`)
    earlier := <-source.calls
    later := command(input)
    watch(event(input, 3))
    send(`{"jsonrpc":"2.0","method":"$/cancelRequest","params":{"id":8}}`)
    earlier <- nil
    synctest.Wait()
    if frames := stateFrames(t, &output); len(frames) != 1 || string(frames[0].ID) != "8" || !frames[0].IsErrorResponse() {
      t.Fatalf("unexpected cancellation reply: %s", &output)
    }
    output.Reset()
    watch(event("file:///unrelated.ts", 2))
    later <- nil
    check("remaining command", "null")
    for _, row := range []struct {
      changes string
      err     error
      want    string
    }{
      {event(input, 2), nil, "null"},
      {event(input, 3), errors.New("old input"), "null"},
      {`[{"uri":"file:///other.ts","type":2},{"uri":"file:///input.ts","type":3}]`, nil, "null"},
      {`[{"type":3}]`, nil, "null"},
      {`"unreadable"`, nil, "null"},
      {`[]`, nil, "edit"},
      {event("file:///other.ts", 3), nil, "edit"},
    } {
      reply := command(input)
      watch(row.changes)
      reply <- row.err
      check(row.changes, row.want)
    }

    write := func(text string) {
      t.Helper()
      if err := os.WriteFile(saved, []byte(text), 0o600); err != nil {
        t.Fatal(err)
      }
      stamp := time.Unix(1_700_000_000, 0)
      if err := os.Chtimes(saved, stamp, stamp); err != nil {
        t.Fatal(err)
      }
    }
    write("one")
    uri := testFileURI(saved)
    if _, err := p.handleEditorEnvelope(didOpenEnvelope(uri, "one"), nil); err != nil {
      t.Fatal(err)
    }
    synctest.Wait()
    save := func() {
      send(fmt.Sprintf(`{"jsonrpc":"2.0","method":"textDocument/didSave","params":{"textDocument":{"uri":%q}}}`, uri))
      synctest.Wait()
    }
    save()
    watch(event(input, 2))
    synctest.Wait()
    before := p.pluginState
    echo := command(uri)
    watch(fmt.Sprintf(`[{"uri":%q,"type":2},{"uri":%q,"type":2}]`, uri, uri))
    watch(event(uri, 2))
    echo <- nil
    check("save echo", "edit")
    if p.pluginState != before {
      t.Error("a repeated save refreshed the project")
    }
    changed := command(uri)
    write("two")
    watch(event(uri, 2))
    changed <- nil
    check("external rewrite", "null")
    restored := func(label string) {
      t.Helper()
      reply := command(uri)
      write("one")
      before := p.pluginState
      watch(event(uri, 2))
      reply <- nil
      check(label, "null")
      if p.pluginState != before+1 {
        t.Errorf("%s did not refresh the project once", label)
      }
    }
    restored("restored after an external rewrite")
    for _, changes := range []string{
      fmt.Sprintf(`[{"uri":%q,"type":2},{"uri":%q,"type":2}]`, input, uri),
      event(uri, 1),
      event(uri, 3),
      fmt.Sprintf(`[{"uri":%q}]`, uri),
      `[{"type":2}]`,
      `"unreadable"`,
    } {
      save()
      write("two")
      watch(changes)
      synctest.Wait()
      restored("restored after " + changes)
    }

    save()
    watch(fmt.Sprintf(`[{"uri":%q,"type":2},{"uri":%q,"type":3}]`, uri, uri))
    synctest.Wait()
    restored("restored after a save echo and deletion")

    send(stateFormatting)
    disk := <-source.calls
    watch(event(stateDocument, 3))
    disk <- nil
    check("disk fallback", "[]")
    send(`{"jsonrpc":"2.0","id":7,"method":"textDocument/codeAction","params":{"textDocument":{"uri":"` + stateDocument + `"},"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"context":{"diagnostics":[]}}}`)
    watch(event(stateDocument, 3))
    const answer = `{"jsonrpc":"2.0","id":7,"result":["upstream"]}`
    if p.augmentUpstream(mustParseEnvelope(t, answer), []byte(answer)) != nil {
      t.Fatal("upstream action lost its pending request")
    }
    check("code actions", `["upstream"]`)
    send(stateEdit)
    send(stateFormatting)
    live := <-source.calls
    watch(event(stateDocument, 3))
    live <- nil
    check("live buffer", "edit")

    // A source that accepts no buffer must still lose its disk result.
    plain := &watchedDiskSource{answers: make(chan struct{})}
    p = NewProxy(ProxyOptions{Source: plain, EditorOut: &output})
    send(`{"jsonrpc":"2.0","id":7,"method":"textDocument/codeAction","params":{"textDocument":{"uri":"` + stateDocument + `"},"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"context":{"diagnostics":[],"only":["source.fixAll.ttsc"]}}}`)
    synctest.Wait()
    watch(event(stateDocument, 1))
    plain.answers <- struct{}{}
    check("local action", "[]")
    send(stateEdit)
    send(stateFormatting)
    synctest.Wait()
    watch(event(stateDocument, 2))
    plain.answers <- struct{}{}
    check("plain formatter", "[]")
  })
}

type watchedDiskSource struct {
  NullPluginSource
  answers chan struct{}
}

func (*watchedDiskSource) CommandIDs() []string { return []string{formatDocumentCommand} }

func (s *watchedDiskSource) CodeActions(string, LSPRange, LSPCodeActionContext) []LSPCodeAction {
  <-s.answers
  return []LSPCodeAction{{Title: "disk"}}
}

func (s *watchedDiskSource) ExecuteCommand(string, []json.RawMessage) (*LSPWorkspaceEdit, error) {
  <-s.answers
  return &LSPWorkspaceEdit{Changes: map[string][]LSPTextEdit{stateDocument: {{NewText: "formatted"}}}}, nil
}
