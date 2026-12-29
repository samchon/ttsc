package lspserver

import (
  "context"
  "errors"
  "reflect"
  "testing"
)

// unnoticedEnd is a request that has ended, though a waiting select has not seen
// it yet. A select over a free turn and an ended request may choose either.
type unnoticedEnd struct{ context.Context }

func (unnoticedEnd) Err() error { return context.Canceled }

// TestResidentRequestsThatEndedStartNothing verifies the last moments of a
// request and of a session.
//
// The turn of the pipe is one value. A request that kept it after its end would
// block every later request, and one that started a process after the session
// closed would leave the process behind.
//
//  1. Let a request get the turn at the moment it ends. Require its error, no
//     process, and the turn back.
//  2. Close the source and call its transports directly, as a request does that
//     passed the first check just before. Require the end of the session from
//     the resident host and from the one-shot command, and nothing started.
//  3. Send a command whose arguments name no document, and require its text to
//     stay in the request.
//
// @evidence contracts/testing.md#behavioral-verification Each call returns the cancellation, the authored host counts no start and no command, and the texts stay where they were.
// @evidence contracts/testing.md#independent-expectations The cancellation is the standard error value, and the requests are written out.
// @evidence contracts/testing.md#distinguishing-cases The ended request differs from the live one only in what the context reports after the turn was taken. The argument rows fail at the shape, the count, the type and the name.
// @evidence contracts/testing.md#execution-ownership The unit calls the real transport over the authored host of this package. No process starts and nothing waits.
func TestResidentRequestsThatEndedStartNothing(t *testing.T) {
  plugin := NativeLSPPluginEntry{Name: "@ttsc/lint", Binary: "/cache/plugin"}
  hosts, source := newAuthoredResidents(t)
  record := newResidentSidecar()
  if _, err := record.call(unnoticedEnd{context.Background()}, source, plugin, serveClientRequest{}); !errors.Is(err, context.Canceled) {
    t.Errorf("an ended request returned %v", err)
  }
  if len(record.turn) != 0 {
    t.Error("an ended request kept the turn")
  }

  if err := source.Close(); err != nil {
    t.Fatal(err)
  }
  if _, err := record.call(t.Context(), source, plugin, serveClientRequest{}); !errors.Is(err, context.Canceled) {
    t.Errorf("the resident host of a closed source returned %v", err)
  }
  if _, err := source.runWithStdin(plugin, serveVerbHints, nil); !errors.Is(err, context.Canceled) {
    t.Errorf("a one-shot command of a closed source returned %v", err)
  }
  if len(hosts.starts) != 0 || hosts.direct != 0 {
    t.Errorf("%d hosts and %d commands started", len(hosts.starts), hosts.direct)
  }

  buffers := []serveDocumentOverlay{{URI: "file:///a.ts", Text: "let a;"}}
  for arguments, named := range map[string]bool{
    `{}`:               false,
    `[]`:               false,
    `[1]`:              false,
    `["file:///b.ts"]`: false,
    `["file:///a.ts"]`: true,
  } {
    request := serveClientRequest{ArgumentsJSON: arguments, Content: "let a;", HasContent: true}
    want := request
    if named {
      want.ContentOverlay, want.Content, want.HasContent = "file:///a.ts", "", false
    }
    request.nameContent(buffers)
    if !reflect.DeepEqual(request, want) {
      t.Errorf("arguments %s: %#v, want %#v", arguments, request, want)
    }
  }
}
