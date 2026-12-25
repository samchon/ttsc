package lspserver

import (
  "bytes"
  "context"
  "encoding/json"
  "errors"
  "fmt"
  "io"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
  "testing/synctest"
  "time"
)

const (
  stateDocument = "file:///ttsc-no-such-folder/a.ts"
  stateConfig   = "file:///ttsc-no-such-folder/tsconfig.json"

  stateEdit  = `{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":"` + stateDocument + `","version":2},"contentChanges":[{"text":"edited"}]}}`
  stateClose = `{"jsonrpc":"2.0","method":"textDocument/didClose","params":{"textDocument":{"uri":"` + stateDocument + `"}}}`
)

// TestLSPDocumentStateDecidesEveryAnswer verifies what the proxy does with a
// request, a late result or a change for each state of the document it is about.
//
// Plugins answer beside the editor's traffic, so every result can be late. One
// that is written over a newer state puts findings and edits where the text no
// longer is, and a buffer that the proxy patched wrongly is what the formatter
// writes back into the user's file.
//
//  1. Format buffers after edits, and require the text the formatter received.
//     Edit or close the document while the formatter works: no edits return.
//  2. Ask for code actions over valid and invalid ranges, clean and edited.
//  3. Write late findings, code actions and project findings after each change,
//     and after the document closed and opened again.
//     Close and edit the document, and require what is forgotten and kept.
//  4. Report watched files, and require which plugin work each one starts.
//     End the editor's stream, and require the end of the upstream's input.
//
// @evidence contracts/testing.md#behavioral-verification The real proxy handles the envelopes; the frames it writes and the calls its plugin source receives are compared.
// @evidence contracts/testing.md#independent-expectations Patched texts, forwarded answers and plugin calls are literals of LSP's position rule and of which state is newer.
// @evidence contracts/testing.md#distinguishing-cases Every state that revokes a result stands beside the one that lets it through: edited and closed beside current, an inverted range beside an empty one, a source input beside a data input.
// @evidence contracts/testing.md#execution-ownership In-package Go unit with a recording source value. Its documents name a folder that does not exist, except the one that opens clean, and no process starts.
func TestLSPDocumentStateDecidesEveryAnswer(t *testing.T) {
  session := func(t *testing.T, source *stateSource) (*Proxy, *bytes.Buffer, func(string)) {
    output := &bytes.Buffer{}
    proxy := NewProxy(ProxyOptions{EditorOut: output, UpstreamIn: io.Discard, Source: source})
    return proxy, output, func(body string) {
      if _, err := proxy.handleEditorEnvelope(mustParseEnvelope(t, body), []byte(body)); err != nil {
        t.Errorf("%s: %v", body, err)
      }
    }
  }

  for _, row := range []struct{ name, open, changes, want string }{
    {"an edit after a full text", "", `{"text":"abc"},{"range":{"start":{"line":0,"character":1},"end":{"line":0,"character":2}},"text":"X"}`, "buffer aXc"},
    {"a line after CRLF", "a\r\nb", `{"range":{"start":{"line":1,"character":0},"end":{"line":1,"character":0}},"text":"X"}`, "buffer a\r\nXb"},
    {"a line after CR", "a\rb", `{"range":{"start":{"line":1,"character":0},"end":{"line":1,"character":0}},"text":"X"}`, "buffer a\rXb"},
    {"an edit of an unknown text", "", `{"range":{"start":{"line":0,"character":0},"end":{"line":0,"character":0}},"text":"X"}`, "no buffer"},
    {"an edit past the last line", "abc", `{"range":{"start":{"line":5,"character":0},"end":{"line":5,"character":0}},"text":"X"}`, "no buffer"},
    {"an edit ending past its line", "abc", `{"range":{"start":{"line":0,"character":1},"end":{"line":0,"character":9}},"text":"X"}`, "no buffer"},
    {"an inverted edit", "abc", `{"range":{"start":{"line":0,"character":2},"end":{"line":0,"character":1}},"text":"X"}`, "no buffer"},
  } {
    t.Run("buffer/"+row.name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        source := &stateSource{}
        _, _, send := session(t, source)
        if row.open != "" {
          text, _ := json.Marshal(row.open)
          send(`{"jsonrpc":"2.0","method":"textDocument/didOpen","params":{"textDocument":{"uri":"` + stateDocument + `","version":1,"text":` + string(text) + `}}}`)
        }
        send(`{"jsonrpc":"2.0","method":"textDocument/didChange","params":{"textDocument":{"uri":"` + stateDocument + `","version":2},"contentChanges":[` + row.changes + `]}}`)
        send(stateFormatting)
        synctest.Wait()
        if !slices.Equal(source.log, []string{row.want}) {
          t.Fatalf("the formatter received %q, want %q", source.log, row.want)
        }
      })
    })
  }

  for _, row := range []struct {
    name, during string
    edits        int
  }{{"unchanged", "", 1}, {"edited", stateEdit, 0}, {"closed", stateClose, 0}} {
    t.Run("formatting/"+row.name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        source := &stateSource{}
        _, output, send := session(t, source)
        source.during = func() {
          if row.during != "" {
            send(row.during)
          }
        }
        send(stateFormatting)
        synctest.Wait()
        frames := stateFrames(t, output)
        var edits []LSPTextEdit
        if len(frames) != 1 || json.Unmarshal(frames[0].Result, &edits) != nil || edits == nil || len(edits) != row.edits {
          t.Fatalf("the formatting was answered with %s, want %d edits", output, row.edits)
        }
      })
    })
  }

  for _, row := range []struct {
    name, before, span string
    augmented          bool
  }{
    {"a range", "", `{"start":{"line":0,"character":1},"end":{"line":0,"character":2}}`, true},
    {"a cursor", "", `{"start":{"line":0,"character":1},"end":{"line":0,"character":1}}`, true},
    {"a later line at an earlier column", "", `{"start":{"line":0,"character":5},"end":{"line":1,"character":2}}`, true},
    {"an inverted line", "", `{"start":{"line":1,"character":0},"end":{"line":0,"character":0}}`, false},
    {"an inverted column", "", `{"start":{"line":0,"character":2},"end":{"line":0,"character":1}}`, false},
    {"an edited document", stateEdit, `{"start":{"line":0,"character":1},"end":{"line":0,"character":2}}`, false},
  } {
    t.Run("code action/"+row.name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        source := &stateSource{}
        proxy, output, send := session(t, source)
        if row.before != "" {
          send(row.before)
        }
        const context = `{"diagnostics":[{"message":"found"}],"only":["quickfix"],"triggerKind":2}`
        send(`{"jsonrpc":"2.0","id":7,"method":"textDocument/codeAction","params":{"textDocument":{"uri":"` + stateDocument + `"},"range":` + row.span + `,"context":` + context + `}}`)
        const answer = `{"jsonrpc":"2.0","id":7,"result":[]}`
        passed := string(proxy.augmentUpstream(mustParseEnvelope(t, answer), []byte(answer)))
        synctest.Wait()
        var actions []LSPCodeAction
        if frames := stateFrames(t, output); len(frames) == 1 {
          _ = json.Unmarshal(frames[0].Result, &actions)
        }
        if row.augmented && (passed != "" || len(actions) != 1 || actions[0].Title != stateDocument+row.span+context) || !row.augmented && (passed != answer || output.Len() != 0) {
          t.Fatalf("upstream's answer passed as %q and the editor received %q", passed, output)
        }
      })
    })
  }

  for _, row := range []struct {
    name    string
    changes []string
    current bool
  }{{"current", nil, true}, {"edited", []string{stateEdit}, false}, {"edited and closed", []string{stateEdit, stateClose}, false}} {
    t.Run("late/"+row.name, func(t *testing.T) {
      proxy, output, send := session(t, &stateSource{})
      document, project := proxy.nextDiagnosticsGenerations(stateDocument)
      pending := pendingCodeActionRequest{uri: stateDocument, generation: proxy.documentGenerationFor(stateDocument)}
      for _, change := range row.changes {
        send(change)
      }
      output.Reset()

      if err := proxy.writeAugmentedCodeActionFrameIfCurrent(pending, []byte(`{"jsonrpc":"2.0","id":7,"result":["augmented"]}`), []byte(`{"jsonrpc":"2.0","id":7,"result":["upstream"]}`)); err != nil {
        t.Fatal(err)
      }
      want := `["upstream"]`
      if row.current {
        want = `["augmented"]`
      }
      if frames := stateFrames(t, output); len(frames) != 1 || string(frames[0].Result) != want {
        t.Errorf("the late code actions were written as %q, want %s", output, want)
      }

      output.Reset()
      if err := proxy.writePluginDiagnosticsIfCurrent(stateDocument, nil, false, document, stateFindings); err != nil {
        t.Fatal(err)
      }
      if written := output.Len() != 0; written != row.current {
        t.Errorf("late document findings were written: %t, want %t", written, row.current)
      }

      output.Reset()
      result, err := proxy.writeProjectDiagnosticsIfCurrent(&LSPProjectDiagnostics{URI: stateConfig}, project, true)
      if err != nil {
        t.Fatal(err)
      }
      if result.accepted != row.current || (output.Len() != 0) != row.current {
        t.Errorf("late project findings were accepted: %t, written %q, want %t", result.accepted, output, row.current)
      }
    })
  }

  t.Run("late/generations", func(t *testing.T) {
    proxy, output, send := session(t, &stateSource{})
    older, _ := proxy.nextDiagnosticsGenerations(stateDocument)
    newer, _ := proxy.nextDiagnosticsGenerations(stateDocument)
    for _, generation := range []uint64{older, newer} {
      output.Reset()
      if err := proxy.writePluginDiagnosticsIfCurrent(stateDocument, nil, false, generation, stateFindings); err != nil {
        t.Fatal(err)
      }
      if written := output.Len() != 0; written != (generation == newer) {
        t.Errorf("findings of generation %d of %d were written: %t", generation, newer, written)
      }
    }
    // A result that took its generation after the edit is still one of the disk.
    send(stateEdit)
    output.Reset()
    document, project := proxy.nextDiagnosticsGenerations(stateDocument)
    if err := proxy.writePluginDiagnosticsIfCurrent(stateDocument, nil, false, document, stateFindings); err != nil {
      t.Fatal(err)
    }
    if result, err := proxy.writeProjectDiagnosticsIfCurrent(&LSPProjectDiagnostics{URI: stateConfig}, project, true); err != nil || result.accepted {
      t.Errorf("project findings beside an edited document were accepted: %t, %v", result.accepted, err)
    }
    if output.Len() != 0 {
      t.Errorf("findings of the disk were written over an edited document: %s", output)
    }
  })

  // A document that opens again is clean, so only the generation tells a result
  // of its first session from one of the second.
  t.Run("late/reopened", func(t *testing.T) {
    synctest.Test(t, func(t *testing.T) {
      file := filepath.Join(t.TempDir(), "a.ts")
      uri := testFileURI(file)
      proxy, output, send := session(t, &stateSource{})
      open := func(text string) {
        t.Helper()
        if err := os.WriteFile(file, []byte(text), 0o644); err != nil {
          t.Fatal(err)
        }
        if _, err := proxy.handleEditorEnvelope(didOpenEnvelope(uri, text), nil); err != nil {
          t.Fatal(err)
        }
        synctest.Wait()
        if proxy.isDocumentDirty(uri) {
          t.Fatal("a document with the text of its file is dirty")
        }
      }
      open("export const first = 1;\n")
      document, project := proxy.diagnosticGeneration[uri], proxy.projectDiagnosticGeneration
      pending := pendingCodeActionRequest{uri: uri, generation: proxy.documentGenerationFor(uri)}
      send(fmt.Sprintf(`{"jsonrpc":"2.0","method":"textDocument/didClose","params":{"textDocument":{"uri":%q}}}`, uri))
      open("export const second = 2;\n")

      output.Reset()
      if err := proxy.writePluginDiagnosticsIfCurrent(uri, nil, false, document, stateFindings); err != nil {
        t.Fatal(err)
      }
      if result, err := proxy.writeProjectDiagnosticsIfCurrent(&LSPProjectDiagnostics{URI: stateConfig}, project, true); err != nil || result.accepted {
        t.Errorf("project findings of the first session were accepted: %t, %v", result.accepted, err)
      }
      if output.Len() != 0 {
        t.Errorf("findings of the first session were written: %s", output)
      }
      if err := proxy.writeAugmentedCodeActionFrameIfCurrent(pending, []byte(`{"jsonrpc":"2.0","id":7,"result":["augmented"]}`), []byte(`{"jsonrpc":"2.0","id":7,"result":["upstream"]}`)); err != nil {
        t.Fatal(err)
      }
      if frames := stateFrames(t, output); len(frames) != 1 || string(frames[0].Result) != `["upstream"]` {
        t.Errorf("code actions of the first session were written as %q", output)
      }
    })
  })

  t.Run("project findings", func(t *testing.T) {
    proxy, output, _ := session(t, &stateSource{})
    finding := LSPDiagnostic{Message: "found", Range: LSPRange{Start: LSPPosition{Line: 3, Character: 1}, End: LSPPosition{Line: 3, Character: 9}}}
    for _, step := range []struct {
      name     string
      findings []LSPDiagnostic
      frames   int
    }{
      {"none yet", nil, 0},
      {"one", []LSPDiagnostic{finding}, 1},
      {"none any more", nil, 1},
      {"still none", nil, 0},
    } {
      output.Reset()
      result, err := proxy.writeProjectDiagnosticsIfCurrent(&LSPProjectDiagnostics{URI: stateConfig, Diagnostics: step.findings}, 0, false)
      if err != nil || !result.accepted || result.frameWritten != (step.frames != 0) {
        t.Fatalf("%s: accepted %t, written %t, %v", step.name, result.accepted, result.frameWritten, err)
      }
      frames := stateFrames(t, output)
      if len(frames) != step.frames {
        t.Fatalf("%s: the editor received %q, want %d frames", step.name, output, step.frames)
      }
      if step.frames == 0 {
        continue
      }
      var published struct {
        URI         string          `json:"uri"`
        Diagnostics []LSPDiagnostic `json:"diagnostics"`
      }
      if err := json.Unmarshal(frames[0].Params, &published); err != nil || published.URI != stateConfig || len(published.Diagnostics) != len(step.findings) {
        t.Fatalf("%s: the editor received %q, %v", step.name, output, err)
      }
      // A finding of the whole project has no place in the configuration's text.
      for _, diagnostic := range published.Diagnostics {
        if diagnostic.Message != "found" || diagnostic.Range != (LSPRange{}) {
          t.Errorf("%s: published %q at %v", step.name, diagnostic.Message, diagnostic.Range)
        }
      }
    }
  })

  t.Run("forgotten and kept", func(t *testing.T) {
    proxy, output, send := session(t, &stateSource{})
    computing, _ := proxy.nextDiagnosticsGenerations(stateDocument)
    send(fmt.Sprintf(`{"jsonrpc":"2.0","method":"workspace/didChangeWatchedFiles","params":{"changes":[{"uri":%q,"type":%d}]}}`, stateDocument, fileChangeTypeDeleted))
    if output.Len() != 0 {
      t.Errorf("a deleted document without findings was published: %s", output)
    }
    if err := proxy.writePluginDiagnosticsIfCurrent(stateDocument, nil, false, computing, stateFindings); err != nil {
      t.Fatal(err)
    }
    if output.Len() != 0 {
      t.Errorf("findings computed before the document was deleted were written: %s", output)
    }
    proxy.pluginDiagnostics[stateDocument] = cachedDiagnostics{diagnostics: marshalLSPDiagnostics(stateFindings)}
    send(stateClose)
    generation, _ := proxy.nextDiagnosticsGenerations(stateDocument)
    output.Reset()
    if err := proxy.writePluginDiagnosticsIfCurrent(stateDocument, nil, false, generation, nil); err != nil || output.Len() != 0 {
      t.Errorf("a closed document kept findings to withdraw when it opened again: %s, %v", output, err)
    }

    // An empty answer that was revoked did not reach the editor, so the next
    // one still has the findings before it to withdraw.
    proxy.pluginDiagnostics[stateDocument] = cachedDiagnostics{diagnostics: marshalLSPDiagnostics(stateFindings)}
    revoked, _ := proxy.nextDiagnosticsGenerations(stateDocument)
    latest, _ := proxy.nextDiagnosticsGenerations(stateDocument)
    for _, answer := range []uint64{revoked, latest} {
      output.Reset()
      if err := proxy.writePluginDiagnosticsIfCurrent(stateDocument, nil, false, answer, nil); err != nil {
        t.Fatal(err)
      }
      if written := output.Len() != 0; written != (answer == latest) {
        t.Errorf("the empty answer of generation %d of %d was written: %t", answer, latest, written)
      }
    }

    send(stateEdit)
    for version, kept := range map[int]bool{1: false, 2: true} {
      body := fmt.Sprintf(`{"jsonrpc":"2.0","method":"textDocument/publishDiagnostics","params":{"uri":%q,"version":%d,"diagnostics":[{"message":"version %d"}]}}`, stateDocument, version, version)
      if ask, err := proxy.passUpstreamDiagnostics(mustParseEnvelope(t, body), []byte(body)); err != nil || ask != nil {
        t.Errorf("an edited document asked its plugins for the compiler's version %d, %v", version, err)
      }
      found := slices.ContainsFunc(proxy.upstreamDiagnostics[stateDocument].diagnostics, func(raw json.RawMessage) bool {
        return strings.Contains(string(raw), fmt.Sprintf("version %d", version))
      })
      if found != kept {
        t.Errorf("the compiler's findings for version %d were kept: %t, want %t", version, found, kept)
      }
    }
  })

  for _, row := range []struct {
    name, uri string
    kind      int
    want      []string
  }{
    {"a changed data input", "file:///inputs/rules.txt", fileChangeTypeChanged, []string{"update file:///inputs/rules.txt, external file:///inputs/rules.txt of [rule]", "hints", "inputs", "project findings [rule]"}},
    {"a deleted data input", "file:///inputs/rules.txt", fileChangeTypeDeleted, []string{"update file:///inputs/rules.txt, external file:///inputs/rules.txt of [rule]", "hints", "inputs", "project findings [rule]"}},
    {"a changed source input", "file:///inputs/rules.ts", fileChangeTypeChanged, []string{"update file:///inputs/rules.ts, external file:///inputs/rules.ts of all", "hints", "inputs", "project findings []"}},
    {"a deleted source input", "file:///inputs/rules.ts", fileChangeTypeDeleted, []string{"reload", "hints", "inputs", "project findings []"}},
    {"a source of the project", "file:///src/main.ts", fileChangeTypeChanged, []string{"update file:///src/main.ts, external", "hints"}},
    {"a file nobody reads", "file:///src/notes.txt", fileChangeTypeChanged, []string{"update file:///src/notes.txt, external"}},
  } {
    t.Run("watched/"+row.name, func(t *testing.T) {
      synctest.Test(t, func(t *testing.T) {
        source := &stateSource{}
        _, _, send := session(t, source)
        send(fmt.Sprintf(`{"jsonrpc":"2.0","method":"workspace/didChangeWatchedFiles","params":{"changes":[{"uri":%q,"type":%d}]}}`, row.uri, row.kind))
        time.Sleep(time.Second)
        synctest.Wait()
        if !slices.Equal(source.log, row.want) {
          t.Fatalf("the plugins were asked for %q, want %q", source.log, row.want)
        }
      })
    })
  }

  t.Run("end of input", func(t *testing.T) {
    upstream := &stateUpstream{}
    proxy := NewProxy(ProxyOptions{EditorIn: strings.NewReader(""), EditorOut: io.Discard, UpstreamIn: upstream})
    if err := proxy.pumpEditorToUpstream(t.Context()); !errors.Is(err, ErrFrameClosed) {
      t.Fatalf("the end of the editor's stream was reported as %v", err)
    }
    if !upstream.closed {
      t.Fatal("the upstream server still waits for input after the editor's stream ended")
    }
  })
}

const stateFormatting = `{"jsonrpc":"2.0","id":7,"method":"textDocument/formatting","params":{"textDocument":{"uri":"` + stateDocument + `"}}}`

var stateFindings = []LSPDiagnostic{{Message: "found"}}

// stateSource records what the proxy asks of it. It declares every file below
// /inputs/ as an input of one rule.
type stateSource struct {
  NullPluginSource
  log    []string
  during func()
}

func (source *stateSource) CommandIDs() []string { return []string{formatDocumentCommand} }

func (source *stateSource) codeActionsFor(_ context.Context, uri string, rng LSPRange, ctx LSPCodeActionContext) []LSPCodeAction {
  span, _ := json.Marshal(rng)
  asked, _ := json.Marshal(ctx)
  return []LSPCodeAction{{Title: uri + string(span) + string(asked)}}
}

func (source *stateSource) executeCommandFor(_ context.Context, _ string, _ []json.RawMessage, content string, hasContent bool) (*LSPWorkspaceEdit, error) {
  if hasContent {
    source.log = append(source.log, "buffer "+content)
  } else {
    source.log = append(source.log, "no buffer")
  }
  if source.during != nil {
    source.during()
  }
  return &LSPWorkspaceEdit{Changes: map[string][]LSPTextEdit{stateDocument: {{NewText: "formatted"}}}}, nil
}

func (source *stateSource) InvalidateResidentPrograms(uris ...string) {
  if len(uris) == 0 {
    source.log = append(source.log, "reload")
  }
}

func (source *stateSource) InvalidateResidentProgramsForOwnedWatchedChanges(changed []string, external []string, owners map[string][]string) {
  text := "update " + strings.Join(changed, " ") + ", external"
  for _, uri := range external {
    // No list of owners means every plugin, an empty one means none.
    whose := "all"
    if owners[uri] != nil {
      whose = fmt.Sprint(owners[uri])
    }
    text += " " + uri + " of " + whose
  }
  source.log = append(source.log, text)
}

func (source *stateSource) RefreshCompletionHints() { source.log = append(source.log, "hints") }

func (source *stateSource) RefreshProjectInputs() { source.log = append(source.log, "inputs") }

func (source *stateSource) ProjectInputOwnersForURI(uri string) []string {
  if strings.HasPrefix(uri, "file:///inputs/") {
    return []string{"rule"}
  }
  return nil
}

func (source *stateSource) ProjectDiagnosticsForOwners(owners []string) projectDiagnosticsRefreshResult {
  source.log = append(source.log, fmt.Sprintf("project findings %v", owners))
  return projectDiagnosticsRefreshResult{complete: true}
}

type stateUpstream struct{ closed bool }

func (upstream *stateUpstream) Write(body []byte) (int, error) { return len(body), nil }

func (upstream *stateUpstream) Close() error {
  upstream.closed = true
  return nil
}

// stateFrames parses the frames of output without consuming it.
func stateFrames(t *testing.T, output *bytes.Buffer) []Envelope {
  t.Helper()
  var frames []Envelope
  reader := NewFrameReader(bytes.NewReader(output.Bytes()))
  for {
    _, body, err := reader.Read()
    if errors.Is(err, ErrFrameClosed) {
      return frames
    }
    if err != nil {
      t.Fatal(err)
    }
    frames = append(frames, mustParseEnvelope(t, string(body)))
  }
}
