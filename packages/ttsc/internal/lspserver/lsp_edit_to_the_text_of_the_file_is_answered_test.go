package lspserver

import (
  "bytes"
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
  "testing/synctest"
)

// TestLSPEditToTheTextOfTheFileIsAnswered verifies that a document gets its
// plugin findings back when an edit leaves it with the text of its file.
//
// Every edit counted as unsaved text. An editor that reloaded a file changed on
// disk, or undid each edit, showed no plugin findings until the next save.
//
//  1. Open two documents with the text of their files. Send edits, with and
//     without another text on disk, and require which documents are asked about.
//  2. Require the findings of the newest state on the screen of a document that
//     has the text of its file, and none on the one of any other.
//  3. Let the watcher tell of the same file afterwards, and require no request.
//  4. Require that an edit of another size does not put the text together.
//
// @evidence contracts/testing.md#behavioral-verification The real proxy handles the editor's notifications over real files; the requests its plugin source receives and the last frame of the document are compared.
// @evidence contracts/testing.md#independent-expectations The requests follow from comparing the authored texts of buffer and file. Each finding carries the count of changes the source had been told of, so a stale publication shows.
// @evidence contracts/testing.md#distinguishing-cases A reload stands beside the same edit without the file, a complete undo beside a partial one, and an equal text beside another one of the same size. A byte order mark on disk alone is no difference, and a text the proxy lost is never the one of the file.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one temporary folder in a synctest bubble; it starts no process.
func TestLSPEditToTheTextOfTheFileIsAnswered(t *testing.T) {
  const (
    whole  = `{"text":%q}`
    insert = `{"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"text":"X"}`
    remove = `{"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":1}},"text":""}`
    lost   = `{"range":{"start":{"line":9,"character":0},"end":{"line":9,"character":0}},"text":"X"}`
  )
  for _, row := range []struct {
    name string
    // file is the text on disk before the first edit, unless it is "saved".
    file  string
    edits []string
    asked []string
  }{
    {"a reload", "written elsewhere", []string{fmt.Sprintf(whole, "written elsewhere")}, []string{"a.ts", "b.ts"}},
    {"a reload below a byte order mark", utf8BOM + "written elsewhere", []string{fmt.Sprintf(whole, "written elsewhere")}, []string{"a.ts", "b.ts"}},
    {"the same edit without the file", "saved", []string{fmt.Sprintf(whole, "written elsewhere")}, nil},
    {"an undone edit", "saved", []string{insert, remove}, []string{"a.ts", "b.ts"}},
    {"a half undone edit", "saved", []string{insert, insert, remove}, nil},
    {"another text of the same size", "saved", []string{fmt.Sprintf(whole, "SAVED")}, nil},
    {"an edit after the undo", "saved", []string{insert, remove, insert}, []string{"a.ts", "b.ts"}},
    {"a lost text", "saved", []string{lost}, nil},
  } {
    t.Run(row.name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        root := t.TempDir()
        source := &followingSource{turn: make(chan struct{}, 1)}
        output := &bytes.Buffer{}
        proxy := NewProxy(ProxyOptions{EditorOut: output, Source: source})
        send := func(body string) {
          t.Helper()
          if _, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); err != nil {
            t.Fatalf("%s: %v", body, err)
          }
          synctest.Wait()
        }
        for _, name := range []string{"a.ts", "b.ts"} {
          file := filepath.Join(root, name)
          if err := os.WriteFile(file, []byte("saved"), 0o600); err != nil {
            t.Fatal(err)
          }
          if _, err := proxy.handleEditorEnvelope(didOpenEnvelope(testFileURI(file), "saved"), nil); err != nil {
            t.Fatal(err)
          }
          synctest.Wait()
        }
        source.asked = nil

        edited := filepath.Join(root, "a.ts")
        uri := testFileURI(edited)
        if row.file != "saved" {
          if err := os.WriteFile(edited, []byte(row.file), 0o600); err != nil {
            t.Fatal(err)
          }
        }
        for index, edit := range row.edits {
          send(fmt.Sprintf(`{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":%q,"version":%d},"contentChanges":[%s]}}`, uri, index+2, edit))
        }
        if !slices.Equal(source.asked, row.asked) {
          t.Fatalf("the source was asked about %q, want %q", source.asked, row.asked)
        }

        answered := row.asked != nil && row.name != "an edit after the undo"
        want := ""
        if answered {
          want = fmt.Sprintf("after change %d", source.changes)
        }
        shown := "nothing was published"
        for _, frame := range stateFrames(t, output) {
          var params struct {
            URI         string          `json:"uri"`
            Diagnostics []LSPDiagnostic `json:"diagnostics"`
          }
          if err := json.Unmarshal(frame.Params, &params); err != nil {
            t.Fatal(err)
          }
          if strings.HasSuffix(params.URI, "/a.ts") {
            shown = ""
            for _, diagnostic := range params.Diagnostics {
              shown = diagnostic.Message
            }
          }
        }
        if shown != want || proxy.isDocumentDirty(uri) == answered {
          t.Errorf("the document shows %q, want %q", shown, want)
        }
        if !answered {
          return
        }

        source.asked = nil
        send(fmt.Sprintf(`{"jsonrpc":"2.0","method":"workspace/didChangeWatchedFiles","params":{"changes":[{"uri":%q,"type":2}]}}`, uri))
        if len(source.asked) != 0 {
          t.Errorf("the watcher told of the same file, and the source was asked about %q", source.asked)
        }
        send(fmt.Sprintf(`{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":%q,"version":9},"contentChanges":[%s]}}`, uri, insert))
        if proxy.documentText[uri].whole {
          t.Error("an edit of another size put the whole text together")
        }
      })
    })
  }
}
