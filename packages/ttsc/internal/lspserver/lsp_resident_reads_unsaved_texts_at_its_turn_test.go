package lspserver

import (
  "io"
  "slices"
  "strings"
  "testing"
  "testing/synctest"
)

// TestResidentReadsUnsavedTextsAtItsTurn verifies which text of a document a
// request carries that waited for the plugin process while the document changed.
//
// The texts were read before the wait and the changes after it, so a save during
// the wait gave the process a text that neither the editor nor the disk had any
// more (samchon/ttsc#2886).
//
//  1. Hold the process on one request about an unsaved document, and start a
//     second request that waits.
//  2. Save, edit or close the document, let the process answer, and require the
//     newest state in the second request.
//  3. Do so for a process that keeps the texts and for one that does not.
//  4. Save while the texts are read, after the changes were taken, and require
//     no old text in this request and the change in the next one.
//
// @evidence contracts/testing.md#behavioral-verification The real proxy handles the editor's notifications and the real source writes to the pipe of a supplied process, whose request lines are read.
// @evidence contracts/testing.md#independent-expectations The request lines are literals of the serve protocol for the state after the notification.
// @evidence contracts/testing.md#distinguishing-cases A save adds a change and removes the text, an edit replaces the text, and a close only removes it. The save between both reads tells the required order from the opposite one, which would send the old text with the change already taken.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; its document names a folder that does not exist and it starts no process.
func TestResidentReadsUnsavedTextsAtItsTurn(t *testing.T) {
  plugin := NativeLSPPluginEntry{Name: "@ttsc/lint", Binary: "/cache/plugin"}
  const (
    head   = `{"verb":"lsp-hints"`
    first  = `,"overlays":[{"uri":"` + stateDocument + `","text":"edited"}]}`
    save   = `{"jsonrpc":"2.0","method":"textDocument/didSave","params":{"textDocument":{"uri":"` + stateDocument + `"}}}`
    change = `{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":"` + stateDocument + `","version":3},"contentChanges":[{"text":"again"}]}}`
  )
  for host, reply := range map[string]string{
    "keeps texts":    `{"result":[],"code":0,"keepsOverlays":true}` + "\n",
    "keeps no texts": `{"result":[],"code":0}` + "\n",
  } {
    for _, row := range []struct{ name, during, want string }{
      {"saved", save, head + `,"changed":["` + stateDocument + `"]}`},
      {"edited again", change, head + `,"overlays":[{"uri":"` + stateDocument + `","text":"again"}]}`},
      {"closed", stateClose, head + `}`},
    } {
      t.Run(host+"/"+row.name, func(t *testing.T) {
        synctest.Test(t, func(t *testing.T) {
          hosts, source := newAuthoredResidents(t)
          release := make(chan struct{})
          hosts.answer = func(string) (string, bool) {
            <-release
            return reply, false
          }
          proxy := NewProxy(ProxyOptions{EditorOut: io.Discard, UpstreamIn: io.Discard, Source: source})
          send := func(body string) {
            if _, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); err != nil {
              t.Errorf("%s: %v", body, err)
            }
          }
          send(stateEdit)
          answers := make(chan error, 2)
          for range 2 {
            go func() {
              _, err := source.run(plugin, serveVerbHints)
              answers <- err
            }()
            synctest.Wait()
          }
          send(row.during)
          close(release)
          for range 2 {
            if err := <-answers; err != nil {
              t.Fatal(err)
            }
          }
          if want := []string{head + first, row.want}; !slices.Equal(hosts.requests, want) {
            t.Fatalf("requests:\n%s\nwant:\n%s", strings.Join(hosts.requests, "\n"), strings.Join(want, "\n"))
          }
        })
      })
    }
  }

  t.Run("saved between both reads", func(t *testing.T) {
    hosts, source := newAuthoredResidents(t)
    hosts.answer = func(string) (string, bool) { return `{"result":[],"code":0}` + "\n", false }
    buffers := []DocumentOverlay{{URI: stateDocument, Text: "edited"}}
    saves := false
    source.SetDocumentOverlayProvider(func() []DocumentOverlay {
      if saves {
        saves = false
        source.InvalidateResidentPrograms(stateDocument)
        buffers = nil
      }
      return buffers
    })
    for request := range 3 {
      saves = request == 1
      if _, err := source.run(plugin, serveVerbHints); err != nil {
        t.Fatal(err)
      }
    }
    if want := []string{head + first, head + `}`, head + `,"changed":["` + stateDocument + `"]}`}; !slices.Equal(hosts.requests, want) {
      t.Fatalf("requests:\n%s\nwant:\n%s", strings.Join(hosts.requests, "\n"), strings.Join(want, "\n"))
    }
  })
}
