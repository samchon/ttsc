package lspserver

import (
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
}
