package lspserver

import (
  "bytes"
  "encoding/json"
  "fmt"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
  "testing/synctest"
)

// TestLSPOpenDocumentsFollowEveryChange verifies that the plugin findings of the
// open documents follow a change of another file.
//
// Only the saved document was asked about. The editor kept the findings of the
// others, which can depend on it, until each was saved itself
// (samchon/ttsc#2887).
//
//  1. Open three documents with the text of their files and one with an unsaved
//     text. Save one, and require its answer before any other request, then one
//     request and one publication for each document without unsaved text.
//  2. Save during the first answer and during a following one, and require one
//     publication of each other document, made from the newest state.
//  3. Report watched files and close documents, and require requests exactly
//     when plugins could have answered from what changed.
//  4. Require project findings once, however many documents bring them, and no
//     request after the session ended.
//
// @evidence contracts/testing.md#behavioral-verification The real proxy handles the editor's notifications; the requests its plugin source receives and the frames it writes are compared.
// @evidence contracts/testing.md#independent-expectations The order and number of requests are literals of the rule that the saved document comes first and the others follow by the age of their findings. Each finding carries the count of changes the source had been told of, so a stale publication shows.
// @evidence contracts/testing.md#distinguishing-cases Each trigger stands beside the closest event that is none: a source beside a text file, a real change beside the watcher's repetition of a save, an unsaved document that closes beside a saved one, an edit beside a save.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one temporary folder in a synctest bubble; it starts no process.
func TestLSPOpenDocumentsFollowEveryChange(t *testing.T) {
  const (
    changed = `{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":%q,"version":2},"contentChanges":[{"text":"edited"}]}}`
    saved   = `{"jsonrpc":"2.0","method":"textDocument/didSave","params":{"textDocument":{"uri":%q}}}`
    closed  = `{"jsonrpc":"2.0","method":"textDocument/didClose","params":{"textDocument":{"uri":%q}}}`
    watched = `{"jsonrpc":"2.0","method":"workspace/didChangeWatchedFiles","params":{"changes":[{"uri":%q,"type":2}]}}`
  )
  for _, row := range []struct {
    name string
    // events are sent in order. A name between two slashes stands for the URI of
    // that file. "hold" makes the source keep the next answer until "answer".
    events []string
    want   []string
    // published counts the frames of each document after the opening.
    published map[string]int
  }{
    {"a save", []string{"hold", "save /a.ts/", "asked a.ts", "answer"}, []string{"a.ts", "b.ts", "c.ts"}, map[string]int{"a.ts": 1, "b.ts": 1, "c.ts": 1}},
    {"an edit and its save", []string{"change /a.ts/", "asked", "save /a.ts/"}, []string{"a.ts", "b.ts", "c.ts"}, map[string]int{"a.ts": 2, "b.ts": 1, "c.ts": 1}},
    {"a save during a save", []string{"hold", "save /a.ts/", "save /b.ts/", "answer"}, []string{"a.ts", "b.ts", "c.ts", "a.ts"}, map[string]int{"a.ts": 2, "b.ts": 1, "c.ts": 1}},
    {"the same save twice", []string{"hold", "save /a.ts/", "save /a.ts/", "answer"}, []string{"a.ts", "a.ts", "b.ts", "c.ts"}, map[string]int{"a.ts": 1, "b.ts": 1, "c.ts": 1}},
    {"a save while others follow", []string{"save /a.ts/ and hold b.ts", "save /a.ts/", "answer"}, []string{"a.ts", "b.ts", "a.ts", "c.ts", "b.ts"}, map[string]int{"a.ts": 2, "b.ts": 1, "c.ts": 1}},
    {"an edit while others follow", []string{"save /a.ts/ and hold b.ts", "change /b.ts/", "answer"}, []string{"a.ts", "b.ts", "c.ts"}, map[string]int{"a.ts": 1, "b.ts": 1, "c.ts": 1}},
    {"a watched source", []string{"watch /other.ts/"}, []string{"a.ts", "b.ts", "c.ts"}, map[string]int{"a.ts": 1, "b.ts": 1, "c.ts": 1}},
    {"a watched configuration", []string{"watch /tsconfig.json/"}, []string{"a.ts", "b.ts", "c.ts"}, map[string]int{"a.ts": 1, "b.ts": 1, "c.ts": 1}},
    {"an unreadable report", []string{`{"jsonrpc":"2.0","method":"workspace/didChangeWatchedFiles","params":{"changes":"all"}}`}, []string{"a.ts", "b.ts", "c.ts"}, map[string]int{"a.ts": 1, "b.ts": 1, "c.ts": 1}},
    {"two watched sources in a row", []string{"hold", "watch /other.ts/", "watch /more.ts/", "answer"}, []string{"a.ts", "b.ts", "c.ts", "a.ts"}, map[string]int{"a.ts": 1, "b.ts": 1, "c.ts": 1}},
    {"a watched text", []string{"watch /notes.txt/"}, nil, map[string]int{}},
    {"the watcher after a save", []string{"save /a.ts/", "watch /a.ts/"}, []string{"a.ts", "b.ts", "c.ts"}, map[string]int{"a.ts": 1, "b.ts": 1, "c.ts": 1}},
    {"the end of an unsaved text", []string{"close /unsaved.ts/"}, []string{"a.ts", "b.ts", "c.ts"}, map[string]int{"a.ts": 1, "b.ts": 1, "c.ts": 1}},
    {"the end of a saved text", []string{"close /c.ts/", "asked", "save /a.ts/"}, []string{"a.ts", "b.ts"}, map[string]int{"a.ts": 1, "b.ts": 1}},
    {"the end of the session", []string{"save /a.ts/ and hold b.ts", "end", "answer"}, []string{"a.ts", "b.ts"}, map[string]int{"a.ts": 1, "b.ts": 1}},
  } {
    t.Run(row.name, func(t *testing.T) {
      // The watcher tells of the saved bytes again, and an ended session shows
      // what it last had.
      settled := row.name == "the watcher after a save" || row.name == "the end of the session"
      synctest.Test(t, func(t *testing.T) {
        root := t.TempDir()
        uri := func(name string) string { return testFileURI(filepath.Join(root, name)) }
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
        for _, name := range []string{"a.ts", "b.ts", "c.ts", "unsaved.ts"} {
          if err := os.WriteFile(filepath.Join(root, name), []byte("saved"), 0o600); err != nil {
            t.Fatal(err)
          }
          text := "saved"
          if name == "unsaved.ts" {
            text = "unsaved"
          }
          if _, err := proxy.handleEditorEnvelope(didOpenEnvelope(uri(name), text), nil); err != nil {
            t.Fatal(err)
          }
          synctest.Wait()
        }
        if want := []string{"a.ts", "b.ts", "c.ts"}; !slices.Equal(source.asked, want) {
          t.Fatalf("opening asked about %q, want %q", source.asked, want)
        }
        source.asked = nil
        output.Reset()

        release := func() {}
        hold := func(name string) {
          held := make(chan struct{})
          release = func() { close(held) }
          source.during = func(asked string) {
            if name == "" || asked == name {
              source.during = nil
              <-held
            }
          }
        }
        for _, event := range row.events {
          verb, rest, _ := strings.Cut(event, " ")
          file, after, _ := strings.Cut(strings.TrimPrefix(rest, "/"), "/")
          if _, name, holds := strings.Cut(after, "and hold "); holds {
            hold(name)
          }
          switch verb {
          case "hold":
            hold("")
          case "answer":
            release()
            synctest.Wait()
          case "asked":
            if got := strings.Join(source.asked, " "); got != rest {
              t.Fatalf("after %q the source was asked about %q", row.events, got)
            }
          case "end":
            proxy.openDocumentsRefresh.close()
          case "save":
            send(fmt.Sprintf(saved, uri(file)))
          case "change":
            send(fmt.Sprintf(changed, uri(file)))
          case "close":
            send(fmt.Sprintf(closed, uri(file)))
          case "watch":
            send(fmt.Sprintf(watched, uri(file)))
          default:
            send(event)
          }
        }
        if !slices.Equal(source.asked, row.want) {
          t.Errorf("the source was asked about %q, want %q", source.asked, row.want)
        }

        published := map[string]int{}
        newest := map[string]string{}
        for _, frame := range stateFrames(t, output) {
          var params struct {
            URI         string          `json:"uri"`
            Diagnostics []LSPDiagnostic `json:"diagnostics"`
          }
          if err := json.Unmarshal(frame.Params, &params); err != nil {
            t.Fatal(err)
          }
          name := params.URI[strings.LastIndex(params.URI, "/")+1:]
          published[name]++
          newest[name] = ""
          if len(params.Diagnostics) != 0 {
            newest[name] = params.Diagnostics[0].Message
          }
        }
        if !maps.Equal(published, row.published) {
          t.Errorf("published %v, want %v", published, row.published)
        }
        if settled {
          return
        }
        for name, message := range newest {
          want := fmt.Sprintf("after change %d", source.changes)
          if proxy.isDocumentDirty(uri(name)) {
            want = ""
          }
          if message != want {
            t.Errorf("%s shows %q, want %q", name, message, want)
          }
        }
      })
    })
  }

  t.Run("project findings", func(t *testing.T) {
    synctest.Test(t, func(t *testing.T) {
      source := &followingSource{turn: make(chan struct{}, 1)}
      output := &bytes.Buffer{}
      proxy := NewProxy(ProxyOptions{EditorOut: output, Source: source})
      root := t.TempDir()
      for _, name := range []string{"a.ts", "b.ts", "c.ts"} {
        file := filepath.Join(root, name)
        if err := os.WriteFile(file, nil, 0o600); err != nil {
          t.Fatal(err)
        }
        if _, err := proxy.handleEditorEnvelope(didOpenEnvelope(testFileURI(file), ""), nil); err != nil {
          t.Fatal(err)
        }
        synctest.Wait()
      }
      for _, project := range []string{"first", "first", "second"} {
        source.project = project
        shown := proxy.projectDiagnosticsURI != "" && strings.Contains(fmt.Sprintf("%s", proxy.projectDiagnostics.diagnostics), project)
        output.Reset()
        body := fmt.Sprintf(watched, testFileURI(filepath.Join(root, "other.ts")))
        if _, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); err != nil {
          t.Fatal(err)
        }
        synctest.Wait()
        frames := strings.Count(output.String(), stateConfig)
        if want := map[bool]int{false: 1, true: 0}[shown]; frames != want {
          t.Errorf("project findings %q were published %d times, want %d", project, frames, want)
        }
      }
    })
  })
}

// followingSource answers one request at a time, like a resident plugin process,
// with a finding that names the changes it was told of when it began.
type followingSource struct {
  NullPluginSource
  turn    chan struct{}
  asked   []string
  changes int
  project string
  during  func(string)
}

func (source *followingSource) Diagnostics(document LSPDocumentVersion) LSPDiagnosticsResult {
  source.turn <- struct{}{}
  defer func() { <-source.turn }()
  name := document.URI[strings.LastIndex(document.URI, "/")+1:]
  source.asked = append(source.asked, name)
  answer := LSPDiagnosticsResult{Document: []LSPDiagnostic{{Message: fmt.Sprintf("after change %d", source.changes)}}}
  if source.project != "" {
    answer.Project = &LSPProjectDiagnostics{URI: stateConfig, Diagnostics: []LSPDiagnostic{{Message: source.project}}}
  }
  if source.during != nil {
    source.during(name)
  }
  return answer
}

func (source *followingSource) InvalidateResidentPrograms(...string) { source.changes++ }
