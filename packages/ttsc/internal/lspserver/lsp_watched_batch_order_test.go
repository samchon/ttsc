package lspserver

import (
  "bytes"
  "errors"
  "fmt"
  "os"
  "path/filepath"
  "testing"
  "testing/synctest"
  "time"
)

// TestLSPWatchedBatchOrder verifies that a disk edit cannot pass a watched
// change while the proxy checks whether a save was repeated (#3376).
//
//  1. Request an edit and hold its plugin response.
//  2. Release the response inside the saved file's timestamp comparison.
//  3. Check which frames can pass before the batch ends and which edits survive.
//
// @evidence contracts/testing.md#behavioral-verification The proxy receives editor envelopes, calls a plugin source and writes real response frames during a watched batch.
// @evidence contracts/testing.md#independent-expectations A deleted file or changed argument invalidates a disk reply. A true save echo preserves it. The live buffer and upstream action survive a disk deletion.
// @evidence contracts/testing.md#distinguishing-cases The saved URI can itself change or precede a deleted target. The comparison overlaps a command success, command error, both action routes and both formatter inputs.
// @evidence contracts/testing.md#execution-ownership This in-package unit supplies the saved metadata and a temporary file. Go's synctest joins the proxy goroutines without starting an editor or plugin process.
func TestLSPWatchedBatchOrder(t *testing.T) {
  file := filepath.Join(t.TempDir(), "saved.ts")
  if err := os.WriteFile(file, []byte("one"), 0o600); err != nil {
    t.Fatal(err)
  }
  info, err := os.Stat(file)
  if err != nil {
    t.Fatal(err)
  }
  uri := projectInputFileURI(file)
  command := fmt.Sprintf(`{"jsonrpc":"2.0","id":7,"method":"workspace/executeCommand","params":{"command":"ttsc.format.document","arguments":[%q]}}`, uri)
  const action = `{"jsonrpc":"2.0","id":7,"method":"textDocument/codeAction","params":{"textDocument":{"uri":"` + stateDocument + `"},"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"context":{"diagnostics":[]`
  const forwarded = action + `}}}`
  const deletion = `,{"uri":"` + stateDocument + `","type":3}`
  for _, row := range []struct {
    name, request, text, next, want string
    failure                         error
    live                            bool
  }{
    {"later target", command, "one", deletion, "null", nil, false},
    {"changed argument", command, "two", "", "null", nil, false},
    {"command error", command, "two", "", "null", errors.New("old argument"), false},
    {"save echo", command, "one", "", "edit", nil, false},
    {"disk formatter", stateFormatting, "one", deletion, "[]", nil, false},
    {"live formatter", stateFormatting, "one", deletion, "edit", nil, true},
    {"local action", action + `,"only":["source.fixAll.ttsc"]}}}`, "one", deletion, "[]", nil, false},
    {"augmented action", forwarded, "one", deletion, `["upstream"]`, nil, false},
  } {
    t.Run(row.name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        var output bytes.Buffer
        source := &editCommandSource{calls: make(chan chan error)}
        options := ProxyOptions{Source: source, EditorOut: &output}
        var release func()
        if row.request != command && row.request != stateFormatting {
          answers := make(chan struct{})
          options.Source = &watchedDiskSource{answers: answers}
          release = func() { close(answers) }
        }
        p := NewProxy(options)
        send := func(body string) {
          t.Helper()
          if _, err := p.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); err != nil {
            t.Fatal(err)
          }
        }
        if row.live {
          send(stateEdit)
        }
        send(row.request)
        if row.request == forwarded {
          const answer = `{"jsonrpc":"2.0","id":7,"result":["upstream"]}`
          if p.augmentUpstream(mustParseEnvelope(t, answer), []byte(answer)) != nil {
            t.Fatal("upstream action lost its request")
          }
        }
        if release == nil {
          reply := <-source.calls
          release = func() { reply <- row.failure }
        }
        synctest.Wait()
        compared := false
        held := watchedSaveInfo{info, func() {
          compared = true
          release()
          synctest.Wait()
          if !row.live && output.Len() != 0 {
            t.Errorf("published a disk edit during save comparison: %s", &output)
          }
          if row.live && output.Len() == 0 {
            t.Error("live formatting waited for a disk comparison")
          }
        }}
        p.savedDocuments = map[string]savedDocument{uri: {file: held, text: row.text}}
        send(fmt.Sprintf(`{"jsonrpc":"2.0","method":"workspace/didChangeWatchedFiles","params":{"changes":[{"uri":%q,"type":2}%s]}}`, uri, row.next))
        if !compared {
          release()
          t.Error("the saved file was never compared")
        }
        synctest.Wait()
        frames := stateFrames(t, &output)
        if len(frames) != 1 || frames[0].IsErrorResponse() || string(frames[0].ID) != "7" {
          t.Fatalf("unexpected reply: %s", &output)
        }
        got := string(frames[0].Result)
        if bytes.Contains(frames[0].Result, []byte(`"formatted"`)) {
          got = "edit"
        }
        if got != row.want || len(p.documentGeneration) != 0 {
          t.Errorf("got %s, want %s and no remaining observations", got, row.want)
        }
      })
    })
  }
}

type watchedSaveInfo struct {
  os.FileInfo
  during func()
}

func (info watchedSaveInfo) ModTime() time.Time {
  info.during()
  return info.FileInfo.ModTime()
}
