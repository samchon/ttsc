package lspserver

import (
  "bytes"
  "errors"
  "path/filepath"
  "testing"
)

// TestProjectInputRegistrationSurvivesRefusals verifies a watcher registration
// that could not be written, that the client rejected or that it cannot take.
//
// Each request is answered once or never. A request that failed and still counts
// as pending stops every later registration, so new inputs stay unwatched for
// the session. One that is repeated for the same inputs loops.
//
//  1. Fail the write of a registration: nothing stays pending, the active one
//     stands, the error is reported and the same inputs are not sent again.
//  2. Change the inputs: they are registered. Fail the write of the cleanup that
//     follows: it is kept for the next change and blocks nothing.
//  3. Reject a registration: the same inputs are not sent again.
//  4. Publish inputs twice to a client without relative patterns: one warning
//     and no request.
//
// @evidence contracts/testing.md#behavioral-verification The real proxy writes the requests, takes the answers and keeps the state that is compared.
// @evidence contracts/testing.md#independent-expectations Counts of requests and warnings and the kept ids follow from the authored failures.
// @evidence contracts/testing.md#distinguishing-cases A failed write, a rejection and a missing capability refuse the same registration in three ways.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; the editor is a writer value and no process starts.
func TestProjectInputRegistrationSurvivesRefusals(t *testing.T) {
  root := t.TempDir()
  snapshot := func(name string) LSPProjectInputSnapshot {
    return LSPProjectInputSnapshot{Root: filepath.ToSlash(root), Files: []string{filepath.ToSlash(filepath.Join(root, name))}}
  }
  signature := func(name string) string {
    return projectInputWatchRegistrationForSnapshot(snapshot(name)).Signature
  }
  source := &mutableProjectInputRegistrationSource{}
  editor := &refusingEditor{}
  proxy := NewProxy(ProxyOptions{EditorOut: editor, Source: source})
  proxy.projectInputWatchReady = true
  proxy.projectInputWatchDynamic = true
  proxy.projectInputWatchRelative = true
  publish := func(name string) {
    source.snapshot = snapshot(name)
    proxy.projectInputsRefreshed()
  }
  idle := func(step, desired string, sent uint64, stale ...string) {
    t.Helper()
    assertProjectInputWatchState(t, proxy, signature(desired), stale, false)
    if len(proxy.pendingClientRequests) != 0 || proxy.projectInputWatchRegistrationSequence != sent {
      t.Fatalf("%s: %d requests are pending and %d registrations were tried, want 0 and %d", step, len(proxy.pendingClientRequests), proxy.projectInputWatchRegistrationSequence, sent)
    }
  }
  refused := func(step string) {
    t.Helper()
    select {
    case err := <-proxy.asyncErrCh:
      if !errors.Is(err, errEditorRefused) {
        t.Fatalf("%s reported %v", step, err)
      }
    default:
      t.Fatalf("%s was not reported", step)
    }
  }

  publish("a")
  respondToPendingProjectInputWatchRequest(t, proxy, false, "")
  first := proxy.projectInputWatchActive.ID
  editor.refuses = true
  publish("b")
  refused("the unwritten registration")
  idle("unwritten registration", "b", 2)
  publish("b")
  idle("the same inputs", "b", 2)
  if proxy.projectInputWatchActive.ID != first {
    t.Fatal("an unwritten registration replaced the active one")
  }

  editor.refuses = false
  publish("c")
  editor.refuses = true
  respondToPendingProjectInputWatchRequest(t, proxy, false, "")
  refused("the unwritten cleanup")
  idle("unwritten cleanup", "c", 3, first)
  third := proxy.projectInputWatchActive.ID
  editor.refuses = false
  publish("d")
  respondToPendingProjectInputWatchRequest(t, proxy, false, "")
  assertProjectInputWatchState(t, proxy, signature("d"), nil, true)

  respondToPendingProjectInputWatchRequest(t, proxy, true, "no more watchers")
  idle("rejected registration", "d", 4)
  publish("d")
  idle("the rejected inputs", "d", 4)
  if proxy.projectInputWatchActive.ID != third {
    t.Fatal("a rejected registration replaced the active one")
  }

  editor.Reset()
  proxy = NewProxy(ProxyOptions{EditorOut: editor, Source: source})
  proxy.projectInputWatchReady = true
  proxy.projectInputWatchDynamic = true
  publish("a")
  publish("b")
  if warnings := bytes.Count(editor.Bytes(), []byte(methodLogMessage)); warnings != 1 || bytes.Contains(editor.Bytes(), []byte(methodRegisterCapability)) {
    t.Fatalf("an unsupporting client received %d warnings in %q", warnings, editor.String())
  }
}

var errEditorRefused = errors.New("the editor refused the frame")

// refusingEditor is an editor stream whose writes fail while refuses is set.
type refusingEditor struct {
  bytes.Buffer
  refuses bool
}

func (editor *refusingEditor) Write(frame []byte) (int, error) {
  if editor.refuses {
    return 0, errEditorRefused
  }
  return editor.Buffer.Write(frame)
}

// WriteString refuses as Write does. The method of the embedded buffer would
// take the header of a frame whose body is refused.
func (editor *refusingEditor) WriteString(frame string) (int, error) {
  return editor.Write([]byte(frame))
}
