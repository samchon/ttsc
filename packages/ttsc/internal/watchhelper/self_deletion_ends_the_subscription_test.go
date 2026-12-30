//go:build linux

package watchhelper

import (
  "os"
  "path/filepath"
  "testing"
)

// A deleted directory ends its subscription with `gone`, and its parent hears
// the deletion as a rename of the entry.
//
// @evidence contracts/testing.md#behavioral-verification Native deletion yields a gone response for child ID 2 and a parent ID 1 rename for child. After an explicit remove request for ID 2, recreation yields no response for that ID before the next sync reply; this does not independently certify automatic helper-map cleanup before explicit removal.
// @evidence contracts/testing.md#independent-expectations Authored IDs 1/2, name child, type rename and gone=true are checked in decoded responses, then any ID-2 response is forbidden in the next sync interval. These are semantic field expectations rather than literal full JSON lines or exact response counts.
// @evidence contracts/testing.md#distinguishing-cases Watched child deletion, simultaneous parent attention and recreation after explicit removal have different expected responses. Gone/rename ordering and duplicate response counts are not asserted.
// @evidence contracts/testing.md#execution-ownership TestSelfDeletionEndsTheSubscription is a Go unit test built only on Linux: it runs the helper's Run in-process over pipes against a real inotify instance and a temporary directory, without starting a built binary.
func TestSelfDeletionEndsTheSubscription(t *testing.T) {
  root := t.TempDir()
  child := filepath.Join(root, "child")
  if err := os.Mkdir(child, 0o755); err != nil {
    t.Fatal(err)
  }
  s := start(t)
  s.add(1, root)
  s.add(2, child)
  if err := os.Remove(child); err != nil {
    t.Fatal(err)
  }
  lines := s.sync(100)
  gone, renamed := false, false
  for _, line := range lines {
    gone = gone || (line.ID == 2 && line.Gone)
    renamed = renamed || (line.ID == 1 && line.Name == "child" && line.Type == "rename")
  }
  if !gone || !renamed {
    t.Fatalf("gone=%v renamed=%v: %+v", gone, renamed, lines)
  }

  // Explicit removal precedes recreation; ID 2 must not hear the later event.
  s.send(Request{Op: "remove", ID: 2})
  if err := os.Mkdir(child, 0o755); err != nil {
    t.Fatal(err)
  }
  for _, line := range s.sync(101) {
    if line.ID == 2 {
      t.Fatalf("a gone subscription heard %+v", line)
    }
  }
}
