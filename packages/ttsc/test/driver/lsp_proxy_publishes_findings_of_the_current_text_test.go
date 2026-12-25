package driver_test

import (
  "encoding/json"
  "os"
  "path/filepath"
  "reflect"
  "strconv"
  "strings"
  "sync"
  "testing"
  "testing/synctest"
  "time"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestLSPProxyPublishesFindingsOfTheCurrentText verifies every publication a
// plugin has a part in: findings of a document and findings of a project.
//
// Plugins read the saved files and may be slow, while the editor replaces all
// findings of an address with each publication. One of an older text shows
// findings where they are not, and a withheld one leaves them there for good.
//
// Each row is a conversation, and every line starts with who speaks:
//
//   - `>` the editor, and the server receives the same bytes;
//   - `<` the server, and the editor receives the same bytes;
//   - `|` the server, and the editor receives what the proxy makes of it;
//   - `?` the editor, and `^` the server receives these bytes later;
//   - `=` the proxy, to the editor;
//   - `.` nobody, for a second;
//   - `~` the plugin, which was held until then, gives its answer.
//
// DISK is the address of a saved file with the text "saved", and MARKED that of
// one which also starts with a byte order mark.
//
//  1. Play each conversation against a source that answers its calls in order.
//  2. Require each message whole before the next one is sent.
//  3. Require that neither side gets anything more, and that the source was asked
//     exactly as often as it has answers.
//
// @evidence contracts/testing.md#behavioral-verification The real Proxy.Run reads and writes both pairs of streams; each frame is compared whole and the calls of the source are counted.
// @evidence contracts/testing.md#independent-expectations Every publication is an authored literal, and the source writes the version it was asked for into its findings.
// @evidence contracts/testing.md#distinguishing-cases Each change that revokes a finding stands beside one that does not, an explicit empty publication beside silence, a document beside the project, and a configuration the server spells as the project does beside one it escapes.
// @evidence contracts/testing.md#execution-ownership This Go unit runs the proxy over in-memory pipes with an authored source and a clock of its own; no editor, server or plugin process starts.
func TestLSPProxyPublishesFindingsOfTheCurrentText(t *testing.T) {
  const (
    a, b          = "file:///ttsc-no-such-folder/a.ts", "file:///ttsc-no-such-folder/b.ts"
    config, other = "file:///project/tsconfig.json", "file:///other/tsconfig.json"
    escaped       = "file:///project/%74sconfig.json" // config, as a server may write it
    input         = "file:///project/spec.md"
    servers       = `{"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":1}},"message":"server"}`
  )
  notify := func(method, params string) string {
    return `{"jsonrpc":"2.0","method":"` + method + `","params":` + params + `}`
  }
  // document names a document, without a version when that is empty.
  document := func(uri, version string) string {
    if version != "" {
      version = `,"version":` + version
    }
    return `{"textDocument":{"uri":"` + uri + `"` + version
  }
  open := func(uri, version, text string) string {
    return notify("textDocument/didOpen", document(uri, version)+`,"languageId":"typescript","text":"`+text+`"}}`)
  }
  change := func(uri, version string) string {
    return notify("textDocument/didChange", document(uri, version)+`},"contentChanges":[{"text":"typed"}]}`)
  }
  save := func(uri, version string) string {
    return notify("textDocument/didSave", document(uri, version)+`}}`)
  }
  shut := func(uri string) string { return notify("textDocument/didClose", document(uri, "")+`}}`) }
  watched := func(uri, kind string) string {
    return notify("workspace/didChangeWatchedFiles", `{"changes":[{"uri":"`+uri+`","type":`+kind+`}]}`)
  }
  publish := func(uri, version string, diagnostics ...string) string {
    if version != "" {
      version = `,"version":` + version
    }
    return notify("textDocument/publishDiagnostics", `{"uri":"`+uri+`"`+version+`,"diagnostics":[`+strings.Join(diagnostics, ",")+`]}`)
  }
  found := func(message string) string {
    return `{"range":{"start":{"line":4,"character":2},"end":{"line":4,"character":6}},"severity":2,"code":"rule","source":"plugin","message":"` + message + `"}`
  }
  // project is a finding without a place, whatever place the source gave it.
  project := func(message string) string {
    return `{"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"severity":2,"code":"rule","source":"plugin","message":"` + message + `"}`
  }

  type answer struct {
    held     bool
    document string // the finding of the document, none when empty
    config   string // the address of the project's findings, none when empty
    project  string // the finding of the project, none when empty
  }
  none := answer{}
  rows := []struct {
    name         string
    documents    []answer // of the calls that name a document
    projects     []answer // of the calls that name none
    conversation []string
  }{
    {name: "beside the server's", documents: []answer{{document: "own"}}, conversation: []string{
      "<" + publish(a, "7", servers), "=" + publish(a, "7", servers, found("own@7")),
    }},
    {name: "beside none of the server", documents: []answer{{document: "own"}}, conversation: []string{
      "<" + publish(a, "7"), "=" + publish(a, "7", found("own@7")),
    }},
    {name: "a save without a version beside the server's", documents: []answer{none, {document: "own"}}, conversation: []string{
      "<" + publish(a, "7", servers), ">" + save(a, ""), "=" + publish(a, "", servers, found("own@none")),
    }},
    {name: "a closed document forgets the server's", documents: []answer{none, {document: "own"}}, conversation: []string{
      "<" + publish(a, "7", servers), ">" + shut(a), ">" + save(a, ""), "=" + publish(a, "", found("own@none")),
    }},
    {name: "a byte order mark is not an edit", documents: []answer{{document: "buffer"}, {document: "disk"}}, conversation: []string{
      ">" + open("DISK", "1", `\ufeffsaved`), "=" + publish("DISK", "1", found("buffer@1")),
      ">" + open("MARKED", "1", "saved"), "=" + publish("MARKED", "1", found("disk@1")),
    }},
    {name: "documents opened with an unsaved text", conversation: []string{">" + open("DISK", "1", "typed"), ">" + open(a, "1", "typed")}},
    {name: "no finding after one", documents: []answer{{document: "own"}, none}, conversation: []string{
      "<" + publish(a, "1"), "=" + publish(a, "1", found("own@1")),
      "<" + publish(a, "2"), "=" + publish(a, "2"),
    }},

    {name: "an edit withdraws all and a save shows the new", documents: []answer{{document: "first"}, {document: "second"}, {document: "third"}}, conversation: []string{
      "<" + publish(a, "1", servers), "=" + publish(a, "1", servers, found("first@1")),
      "?" + change(a, "2"), "=" + publish(a, "2"), "^" + change(a, "2"),
      ">" + save(a, ""), "=" + publish(a, "", found("second@none")),
      "?" + change(a, "3"), "=" + publish(a, "3"), "^" + change(a, "3"),
      ">" + save(a, "3"), "=" + publish(a, "3", found("third@3")),
    }},
    {name: "the server's of an older unsaved text", documents: []answer{{document: "own"}}, conversation: []string{
      ">" + change(a, "2"), ">" + change(a, "3"), "<" + publish(a, "2", servers),
      ">" + save(a, ""), "=" + publish(a, "", found("own@none")),
    }},
    {name: "the server's of the current unsaved text", documents: []answer{{document: "own"}}, conversation: []string{
      ">" + change(a, "2"), "<" + publish(a, "2", servers),
      ">" + save(a, ""), "=" + publish(a, "", servers, found("own@none")),
    }},

    {name: "late findings after the server's newer ones", documents: []answer{{held: true, document: "late"}, none}, conversation: []string{
      ">" + open("DISK", "1", "saved"), "<" + publish("DISK", "2"), "~",
    }},
    {name: "late findings after a newer save", documents: []answer{{held: true, document: "late"}, {document: "own"}}, conversation: []string{
      ">" + save(a, ""), ">" + save(a, ""), "=" + publish(a, "", found("own@none")), "~",
    }},
    {name: "late findings of an edited document", documents: []answer{{held: true, document: "late"}}, conversation: []string{">" + save(a, "1"), ">" + change(a, "2"), "~"}},
    {name: "late findings of a closed document", documents: []answer{{held: true, document: "late"}}, conversation: []string{">" + save(a, "1"), ">" + shut(a), "~"}},
    {name: "late findings beside an edited document", documents: []answer{{held: true, document: "late"}}, conversation: []string{
      ">" + save(a, "1"), ">" + change(b, "2"), "~", "=" + publish(a, "1", found("late@1")),
    }},
    // The first publication waits for the editor to read, and the editor for
    // nobody: its second save must still pass.
    {name: "a save while a publication is not read", documents: []answer{{document: "first"}, {document: "second"}}, conversation: []string{
      ">" + save(a, "1"), ".", ">" + save(a, "2"),
      "=" + publish(a, "1", found("first@1")), "=" + publish(a, "2", found("second@2")),
    }},

    {name: "a project beside its documents", documents: []answer{
      {config: config, project: "rule"}, {document: "own", config: config, project: "rule"}, {config: config}, {config: config},
    }, conversation: []string{
      ">" + save(a, "1"), "=" + publish(config, "", project("rule")),
      ">" + save(b, "1"), "=" + publish(b, "1", found("own@1")), "=" + publish(config, "", project("rule")),
      ">" + save(a, "2"), "=" + publish(config, ""),
      ">" + save(a, "3"),
    }},
    {name: "another project", documents: []answer{{config: config, project: "rule"}, {config: other, project: "next"}}, conversation: []string{
      ">" + save(a, "1"), "=" + publish(config, "", project("rule")),
      ">" + save(a, "2"), "=" + publish(config, ""), "=" + publish(other, "", project("next")),
    }},
    {name: "a project beside the server's", documents: []answer{none, {config: config, project: "rule"}}, conversation: []string{
      "<" + publish(config, "", servers), ">" + save(a, "1"), "=" + publish(config, "", servers, project("rule")),
    }},
    // The server publishes a configuration with every load of its project, and
    // speaks for its own findings alone (samchon/ttsc#2927).
    {name: "the server's beside a project", documents: []answer{{config: config, project: "rule"}, none, none}, conversation: []string{
      ">" + save(a, "1"), "=" + publish(config, "", project("rule")),
      "|" + publish(config, ""), "=" + publish(config, "", project("rule")),
      "|" + publish(config, "", servers), "=" + publish(config, "", servers, project("rule")),
    }},
    {name: "the server's under another spelling", documents: []answer{{config: config, project: "rule"}, none, none}, conversation: []string{
      ">" + save(a, "1"), "=" + publish(config, "", project("rule")),
      "|" + publish(escaped, "", servers), "=" + publish(config, "", servers, project("rule")),
      "|" + publish(escaped, ""), "=" + publish(config, "", project("rule")),
    }},
    {name: "a project after the server's under another spelling", documents: []answer{none, {config: config, project: "rule"}}, conversation: []string{
      "<" + publish(escaped, "", servers), ">" + save(a, "1"),
      "=" + publish(escaped, ""), "=" + publish(config, "", servers, project("rule")),
    }},
    {name: "an edited configuration keeps its project's", documents: []answer{{document: "own", config: config, project: "rule"}}, conversation: []string{
      ">" + save(config, "1"), "=" + publish(config, "1", found("own@1")), "=" + publish(config, "", found("own@1"), project("rule")),
      "?" + change(config, "2"), "=" + publish(config, "2", project("rule")), "^" + change(config, "2"),
    }},
    {name: "a closed configuration keeps the server's", documents: []answer{{config: config, project: "rule"}, none, {config: config}}, conversation: []string{
      ">" + save(a, "1"), "=" + publish(config, "", project("rule")),
      "|" + publish(config, "", servers), "=" + publish(config, "", servers, project("rule")),
      ">" + shut(config), ">" + save(b, "1"), "=" + publish(config, "", servers),
    }},
    {name: "a late project after a newer one", documents: []answer{{held: true, config: config, project: "late"}, {config: config, project: "rule"}}, conversation: []string{
      ">" + save(a, "1"), ">" + save(b, "1"), "=" + publish(config, "", project("rule")), "~",
    }},
    {name: "a late project after any edit", documents: []answer{{held: true, config: config, project: "late"}}, conversation: []string{">" + save(a, "1"), ">" + change(b, "2"), "~"}},

    // Creation and deletion come as one burst and need one answer.
    {name: "a changed input", projects: []answer{{config: config, project: "rule"}, {config: config}}, conversation: []string{
      ">" + watched(input, "2"), "=" + publish(config, "", project("rule")),
      ">" + watched(input, "1"), ">" + watched(input, "3"), "=" + publish(config, ""),
      ">" + watched("file:///project/README.md", "2"), ">" + watched("https://example.com/openapi.json", "2"),
    }},
    {name: "an input changed again during the answer", projects: []answer{{held: true, config: config, project: "late"}, {config: config}}, conversation: []string{
      ">" + watched(input, "2"), ".", ">" + watched(input, "2"), "~", "=" + publish(config, ""),
    }},
    {name: "an input changed beside an unsaved document", projects: []answer{{config: config, project: "rule"}}, conversation: []string{
      ">" + open(a, "1", "typed"), ">" + watched(input, "2"), ".", ">" + shut(a), "=" + publish(config, "", project("rule")),
    }},
    // The server's publication revokes the answer, and brings none of its own.
    {name: "an input whose answer was revoked", documents: []answer{none, none}, projects: []answer{
      {config: config, project: "rule"}, {held: true, config: config}, {config: config},
    }, conversation: []string{
      ">" + watched(input, "2"), "=" + publish(config, "", project("rule")),
      ">" + open(a, "1", "typed"), ">" + watched(input, "2"), ".",
      ">" + save(a, "2"), ".", "<" + publish(a, "2"), "~", "=" + publish(config, ""),
    }},
  }

  for _, row := range rows {
    t.Run(row.name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        release := make(chan struct{})
        answerHeld := sync.OnceFunc(func() { close(release) })
        var mu sync.Mutex
        documents, projects := 0, 0
        take := func(kind string, answers []answer, calls *int) answer {
          mu.Lock()
          index := *calls
          *calls++
          mu.Unlock()
          if index >= len(answers) {
            t.Errorf("the source was asked for the findings of a %s %d times, want %d", kind, index+1, len(answers))
            return none
          }
          if answers[index].held {
            <-release
          }
          return answers[index]
        }
        findings := func(message string) []driver.LSPDiagnostic {
          if message == "" {
            return []driver.LSPDiagnostic{}
          }
          return []driver.LSPDiagnostic{{
            Range:    driver.LSPRange{Start: driver.LSPPosition{Line: 4, Character: 2}, End: driver.LSPPosition{Line: 4, Character: 6}},
            Severity: driver.LSPDiagnosticSeverityWarning, Code: "rule", Source: "plugin", Message: message,
          }}
        }
        ofProject := func(given answer) *driver.LSPProjectDiagnostics {
          if given.config == "" {
            return nil
          }
          return &driver.LSPProjectDiagnostics{URI: given.config, Diagnostics: findings(given.project)}
        }
        source := &findingSource{projects: func() *driver.LSPProjectDiagnostics {
          return ofProject(take("project", row.projects, &projects))
        }}
        source.diagnosticsResultFor = func(document driver.LSPDocumentVersion) driver.LSPDiagnosticsResult {
          given := take("document", row.documents, &documents)
          message := given.document
          if message != "" && document.Version == nil {
            message += "@none"
          } else if message != "" {
            message += "@" + strconv.Itoa(*document.Version)
          }
          return driver.LSPDiagnosticsResult{Document: findings(message), Project: ofProject(given)}
        }
        folder := t.TempDir()
        addresses := make([]string, 0, 4)
        for name, text := range map[string]string{"DISK": "saved", "MARKED": "\ufeffsaved"} {
          file := filepath.Join(folder, name+".ts")
          if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
            t.Fatal(err)
          }
          addresses = append(addresses, `"`+name+`"`, `"`+fileURIForPath(file)+`"`)
        }
        address := strings.NewReplacer(addresses...)

        h := newProxyHarness(t, source)
        t.Cleanup(answerHeld)
        for _, line := range row.conversation {
          message := address.Replace(line[1:])
          switch line[0] {
          case '>', '?', '<', '|':
            // The calls the last message started have begun.
            synctest.Wait()
          }
          switch line[0] {
          case '>':
            h.sendEditor([]byte(message))
            if got := string(h.recvUpstream()); got != message {
              t.Fatalf("the server received:\n%s\nwant:\n%s", got, message)
            }
          case '<':
            h.sendUpstream([]byte(message))
            if got := string(h.recvEditor()); got != message {
              t.Fatalf("the editor received:\n%s\nwant:\n%s", got, message)
            }
          case '|':
            h.sendUpstream([]byte(message))
          case '?':
            h.sendEditor([]byte(message))
          case '^':
            if got := string(h.recvUpstream()); got != message {
              t.Fatalf("the server received:\n%s\nwant:\n%s", got, message)
            }
          case '.':
            time.Sleep(time.Second)
            synctest.Wait()
          case '~':
            answerHeld()
          case '=':
            body := h.recvEditor()
            var got, want any
            if err := json.Unmarshal([]byte(message), &want); err != nil {
              t.Fatalf("%s: %v", message, err)
            }
            if err := json.Unmarshal(body, &got); err != nil || !reflect.DeepEqual(got, want) {
              t.Fatalf("the editor received:\n%s\nwant:\n%s", body, message)
            }
          }
        }
        h.expectNoUpstreamFrame()
        h.expectNoEditorFrame()
        mu.Lock()
        defer mu.Unlock()
        if documents != len(row.documents) || projects != len(row.projects) {
          t.Fatalf("the source was asked %d times for a document and %d times for the project, want %d and %d", documents, projects, len(row.documents), len(row.projects))
        }
      })
    })
  }
}

// findingSource is a source whose project depends on one file outside the
// Program, and which answers for the project alone too.
type findingSource struct {
  stubSource
  projects func() *driver.LSPProjectDiagnostics
}

func (s *findingSource) ProjectInputMatchesURI(uri string) bool {
  return uri == "file:///project/spec.md"
}

func (s *findingSource) ProjectDiagnostics() *driver.LSPProjectDiagnostics { return s.projects() }
