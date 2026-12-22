package lspserver

import (
  "encoding/json"
  "reflect"
  "strings"
  "testing"
)

// TestResidentSendsAnUnsavedTextOnce verifies which unsaved texts travel with
// each request to the resident plugin process.
//
// Every request carried the whole text of every unsaved document, changed or
// not.
//
//  1. Let a host say that it keeps the texts, and require an unchanged document
//     by name alone, a changed or new one with its text, and a saved one not at
//     all.
//  2. Require every text again after a reply that does not say so, and from a
//     new host after the first one broke.
//  3. Require every text on every request to a host that never says so.
//  4. Format an unsaved document and require its text in the request once: by
//     name after the host said that it keeps texts, also when a request without
//     unsaved documents came between, and in full before that, to a new host,
//     and for a text that is not the document's.
//
// @evidence contracts/testing.md#behavioral-verification The real source writes to the pipe of a supplied process, and the received request lines are read.
// @evidence contracts/testing.md#independent-expectations The request lines are literals of the serve protocol that @ttsc/lint implements.
// @evidence contracts/testing.md#distinguishing-cases Unchanged, changed, saved and reopened documents differ by one step each. A host that lost the texts and one that never kept them would answer over the saved file if they got names alone.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; it starts no process.
func TestResidentSendsAnUnsavedTextOnce(t *testing.T) {
  plugin := NativeLSPPluginEntry{Name: "@ttsc/lint", Binary: "/cache/plugin"}
  const (
    head  = `{"verb":"lsp-hints"`
    keeps = `{"result":[],"code":0,"keepsOverlays":true}` + "\n"
    plain = `{"result":[],"code":0}` + "\n"
  )
  text := func(name, text string) DocumentOverlay {
    return DocumentOverlay{URI: "file:///" + name + ".ts", Text: text}
  }
  both := `,"overlays":[{"uri":"file:///a.ts","text":"a2"},{"uri":"file:///b.ts","text":"b1"}]}`
  steps := []struct {
    buffers []DocumentOverlay
    want    string
    reply   string
  }{
    {[]DocumentOverlay{text("a", "a1"), text("b", "b1")}, head + `,"overlays":[{"uri":"file:///a.ts","text":"a1"},{"uri":"file:///b.ts","text":"b1"}]}`, keeps},
    {[]DocumentOverlay{text("a", "a1"), text("b", "b1")}, head + `,"heldOverlays":["file:///a.ts","file:///b.ts"]}`, keeps},
    {[]DocumentOverlay{text("a", "a2"), text("b", "b1")}, head + `,"overlays":[{"uri":"file:///a.ts","text":"a2"}],"heldOverlays":["file:///b.ts"]}`, keeps},
    {[]DocumentOverlay{text("a", "a2")}, head + `,"heldOverlays":["file:///a.ts"]}`, keeps},
    {[]DocumentOverlay{text("a", "a2"), text("b", "b1")}, head + `,"overlays":[{"uri":"file:///b.ts","text":"b1"}],"heldOverlays":["file:///a.ts"]}`, plain},
    {[]DocumentOverlay{text("a", "a2"), text("b", "b1")}, head + both, keeps},
    {[]DocumentOverlay{text("a", "a2"), text("b", "b1")}, head + `,"heldOverlays":["file:///a.ts","file:///b.ts"]}`, "broken\n"},
    {[]DocumentOverlay{text("a", "a2"), text("b", "b1")}, head + both, plain},
    {[]DocumentOverlay{text("a", "a2"), text("b", "b1")}, head + both, plain},
  }
  hosts, source := newAuthoredResidents(t)
  var buffers []DocumentOverlay
  source.SetDocumentOverlayProvider(func() []DocumentOverlay { return buffers })
  hosts.answer = func(string) (string, bool) { return steps[len(hosts.requests)-1].reply, false }
  var want []string
  for _, step := range steps {
    buffers = step.buffers
    if _, err := source.run(plugin, serveVerbHints); err != nil {
      t.Fatal(err)
    }
    want = append(want, step.want)
  }
  if !reflect.DeepEqual(hosts.requests, want) {
    t.Fatalf("requests:\n%s\nwant:\n%s", strings.Join(hosts.requests, "\n"), strings.Join(want, "\n"))
  }
  if len(hosts.starts) != 2 {
    t.Fatalf("%d hosts started, want one more after the broken reply", len(hosts.starts))
  }

  const (
    format = `{"verb":"lsp-execute-command","command":"ttsc.format.document","argumentsJson":"[\"file:///a.ts\"]"`
    named  = format + `,"contentOverlay":"file:///a.ts"`
    held   = `,"heldOverlays":["file:///a.ts"]}`
  )
  sent := func(text string) string {
    return `,"overlays":[{"uri":"file:///a.ts","text":"` + text + `"}]}`
  }
  formats := []struct {
    name    string
    buffers []DocumentOverlay
    content string
    want    string
    reply   string
  }{
    {"before the host said anything", []DocumentOverlay{text("a", "a1")}, "a1", format + `,"content":"a1","hasContent":true` + sent("a1"), keeps},
    {"a held text", []DocumentOverlay{text("a", "a1")}, "a1", named + held, keeps},
    {"a changed text", []DocumentOverlay{text("a", "a2")}, "a2", named + sent("a2"), keeps},
    {"a text the document no longer has", []DocumentOverlay{text("a", "a3")}, "a2", format + `,"content":"a2","hasContent":true` + sent("a3"), keeps},
    {"a saved document", nil, "a3", format + `,"content":"a3","hasContent":true}`, plain},
    {"an empty document after it", []DocumentOverlay{text("b", ""), text("a", "")}, "", named + `,"overlays":[{"uri":"file:///b.ts","text":""},{"uri":"file:///a.ts","text":""}]}`, keeps},
    {"a host that breaks", []DocumentOverlay{text("a", "a4")}, "a4", named + sent("a4"), "broken\n"},
    {"a new host", []DocumentOverlay{text("a", "a4")}, "a4", format + `,"content":"a4","hasContent":true` + sent("a4"), plain},
    {"a host that keeps no text", []DocumentOverlay{text("a", "a4")}, "a4", format + `,"content":"a4","hasContent":true` + sent("a4"), plain},
  }
  hosts, source = newAuthoredResidents(t)
  source.SetDocumentOverlayProvider(func() []DocumentOverlay { return buffers })
  hosts.answer = func(string) (string, bool) { return formats[len(hosts.requests)-1].reply, false }
  for i, step := range formats {
    buffers = step.buffers
    if _, err := source.runExecuteCommand(t.Context(), plugin, "ttsc.format.document", []json.RawMessage{json.RawMessage(`"file:///a.ts"`)}, step.content, true, nil, nil); err != nil {
      t.Fatal(err)
    }
    if hosts.requests[i] != step.want {
      t.Fatalf("%s:\n%s\nwant:\n%s", step.name, hosts.requests[i], step.want)
    }
  }
}
