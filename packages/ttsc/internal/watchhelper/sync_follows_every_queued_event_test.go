//go:build linux

package watchhelper

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"
)

// Sync reads the instance empty first, so an edit made before it is answered
// is reported ahead of the answer.
//
// @evidence contracts/testing.md#behavioral-verification Responses preceding the actual sync reply contain all 200 authored file names for subscription ID 1, with change/rename event types. Multiple native events for one file may occur, so exact event count and ordering are not asserted.
// @evidence contracts/testing.md#independent-expectations Count 200 and names f000 through f199 follow from the authored creation population, independently of the helper decoder. Literal ID 1 and declared change/rename response types distinguish unrelated or non-event responses.
// @evidence contracts/testing.md#distinguishing-cases All distinct creations finish before the sync request, whose matching reply ends the observed interval. Missing or altered names fail even if the total count remains 200; concurrent creation and kernel overflow are separate cases.
// @evidence contracts/testing.md#execution-ownership TestSyncFollowsEveryQueuedEvent is a Go unit test built only on Linux: it runs the helper's Run in-process over pipes against a real inotify instance and a temporary directory, without starting a built binary.
func TestSyncFollowsEveryQueuedEvent(t *testing.T) {
  root := t.TempDir()
  s := start(t)
  s.add(1, root)
  for index := 0; index < 200; index++ {
    name := filepath.Join(root, fmt.Sprintf("f%03d", index))
    if err := os.WriteFile(name, []byte("x"), 0o644); err != nil {
      t.Fatal(err)
    }
  }
  lines := s.sync(100)
  names := map[string]bool{}
  for _, line := range lines {
    if line.ID != 1 || (line.Type != "rename" && line.Type != "change") {
      t.Fatalf("unexpected response before sync: %+v", line)
    }
    names[line.Name] = true
  }
  if len(names) != 200 {
    t.Fatalf("heard %d of 200 entries before the sync answer", len(names))
  }
  for index := 0; index < 200; index++ {
    name := fmt.Sprintf("f%03d", index)
    if !names[name] {
      t.Fatalf("missing authored entry %q before sync", name)
    }
  }
}
