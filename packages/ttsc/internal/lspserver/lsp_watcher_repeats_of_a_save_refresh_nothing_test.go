package lspserver

import (
  "encoding/json"
  "io"
  "os"
  "path/filepath"
  "testing"
  "time"
)

// TestLSPWatcherRepeatsOfASaveRefreshNothing verifies one save asks the plugins
// for their hints once, although the editor's file watcher tells of it again.
//
// A hints request walks the whole project. Every save scheduled two.
//
//  1. Save an open document, then report the same file as changed.
//  2. Write the file again behind the editor, once with another time, once with
//     another size and once with another text of the same size and time, and
//     require a refresh for each.
//  3. Report the saved file together with another one, as created or deleted,
//     after it was closed, and one that was never open, and require a refresh.
//
// @evidence contracts/testing.md#behavioral-verification The real handler receives the save and the watcher's report over a real file, and the source counts the refreshes it is asked for.
// @evidence contracts/testing.md#independent-expectations One refresh for a save and one for each real change are literals.
// @evidence contracts/testing.md#distinguishing-cases Each write after the save differs from the saved file in one property alone.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one temporary folder; it starts no process.
func TestLSPWatcherRepeatsOfASaveRefreshNothing(t *testing.T) {
  const text = "export const a = 1;\n"
  written := time.Date(2026, 1, 2, 3, 4, 5, 0, time.UTC)
  write := func(t *testing.T, file, text string, at time.Time) {
    t.Helper()
    if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
      t.Fatal(err)
    }
    if err := os.Chtimes(file, at, at); err != nil {
      t.Fatal(err)
    }
  }
  type change struct {
    URI  string `json:"uri"`
    Type int    `json:"type"`
  }
  for _, row := range []struct {
    name      string
    after     func(t *testing.T, file string)
    closed    bool
    also      bool
    kind      int
    refreshes int64
  }{
    {name: "the save alone", kind: fileChangeTypeChanged, refreshes: 1},
    {name: "a later time", kind: fileChangeTypeChanged, refreshes: 2, after: func(t *testing.T, file string) { write(t, file, text, written.Add(time.Second)) }},
    {name: "another size", kind: fileChangeTypeChanged, refreshes: 2, after: func(t *testing.T, file string) { write(t, file, text+"\n", written) }},
    {name: "another text", kind: fileChangeTypeChanged, refreshes: 2, after: func(t *testing.T, file string) { write(t, file, "export const b = 1;\n", written) }},
    {name: "with another file", kind: fileChangeTypeChanged, refreshes: 2, also: true},
    {name: "created", kind: fileChangeTypeCreated, refreshes: 2},
    {name: "deleted", kind: fileChangeTypeDeleted, refreshes: 2, after: func(t *testing.T, file string) {
      if err := os.Remove(file); err != nil {
        t.Fatal(err)
      }
    }},
    {name: "closed", kind: fileChangeTypeChanged, refreshes: 2, closed: true},
  } {
    t.Run(row.name, func(t *testing.T) {
      root := t.TempDir()
      file := filepath.Join(root, "a.ts")
      write(t, file, text, written)
      uri := testFileURI(file)
      source := &refreshCountingSource{}
      proxy := NewProxy(ProxyOptions{EditorOut: io.Discard, UpstreamIn: io.Discard, Source: source})
      send := func(method string, params any) {
        t.Helper()
        raw, err := json.Marshal(params)
        if err != nil {
          t.Fatal(err)
        }
        if _, err := proxy.handleEditorEnvelope(Envelope{JSONRPC: "2.0", Method: method, Params: raw}, nil); err != nil {
          t.Fatal(err)
        }
      }
      document := map[string]any{"textDocument": map[string]any{"uri": uri}}
      if _, err := proxy.handleEditorEnvelope(didOpenEnvelope(uri, text), nil); err != nil {
        t.Fatal(err)
      }
      send(methodDidSave, document)
      if row.closed {
        send(methodDidClose, document)
      }
      if row.after != nil {
        row.after(t, file)
      }
      changes := []change{{URI: uri, Type: row.kind}}
      if row.also {
        changes = append(changes, change{URI: testFileURI(filepath.Join(root, "b.ts")), Type: fileChangeTypeChanged})
      }
      send(methodDidChangeWatchedFiles, map[string]any{"changes": changes})
      if got := source.refreshes.Load(); got != row.refreshes {
        t.Fatalf("the source was asked %d times, want %d", got, row.refreshes)
      }
    })
  }
}
