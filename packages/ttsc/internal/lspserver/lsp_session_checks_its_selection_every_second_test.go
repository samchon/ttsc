package lspserver

import (
  "bytes"
  "errors"
  "io"
  "testing"
  "testing/synctest"
  "time"
)

// polledSelectionSource is current until the check of its last remaining second.
type polledSelectionSource struct {
  NullPluginSource
  remaining int
}

func (source *polledSelectionSource) polledPluginSelectionCheck() func() bool {
  return func() bool {
    source.remaining--
    return source.remaining > 0
  }
}

// TestLSPSessionChecksItsSelectionEverySecond verifies how a session finds a
// change that no editor watcher can report.
//
// Some inputs of the plugin selection have names that an editor cannot
// represent, so the session itself looks at them. A check that never comes
// leaves the old plugins running, and one that comes too often costs a file
// system walk each time.
//
//  1. Run a session whose selection is current for two checks and stale at the
//     third.
//  2. Require the restart verdict after three seconds, and one notice.
//
// @evidence contracts/testing.md#behavioral-verification Run returns the restart error at the third second and has told the editor of the change once.
// @evidence contracts/testing.md#independent-expectations The three seconds follow from the number of checks that the source grants. The clock of the bubble moves by nothing else.
// @evidence contracts/testing.md#distinguishing-cases A session that polled at another pace, stopped after a current answer, or took a current answer for a stale one ends at another time or never.
// @evidence contracts/testing.md#execution-ownership The unit runs the real Proxy.Run in a synctest bubble over pipes of its own, so the seconds cost no time. No editor or upstream process runs.
func TestLSPSessionChecksItsSelectionEverySecond(t *testing.T) {
  synctest.Test(t, func(t *testing.T) {
    editorIn, editor := io.Pipe()
    upstreamOut, upstream := io.Pipe()
    defer editor.Close()
    defer upstream.Close()
    output := &bytes.Buffer{}
    proxy := NewProxy(ProxyOptions{
      EditorIn: editorIn, EditorOut: output, UpstreamIn: io.Discard, UpstreamOut: upstreamOut,
      Source: &polledSelectionSource{remaining: 3},
    })
    proxy.projectInputWatchReady = true
    begin := time.Now()
    if err := proxy.Run(t.Context()); !errors.Is(err, ErrLSPPluginSelectionChanged) {
      t.Fatalf("the session ended with %v, want %v", err, ErrLSPPluginSelectionChanged)
    }
    if took := time.Since(begin); took != 3*time.Second {
      t.Errorf("the stale selection was found after %v, want 3s", took)
    }
    frames := stateFrames(t, output)
    if len(frames) != 1 || frames[0].Method != methodPluginSelectionChanged {
      t.Errorf("the editor received %q, want one notice of the change", output)
    }
  })
}
