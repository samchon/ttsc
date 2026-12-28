//go:build linux

package watchhelper

import (
  "os"
  "path/filepath"
  "testing"
)

func named(lines []Response, name string) []Response {
  var matched []Response
  for _, line := range lines {
    if line.Name == name {
      matched = append(matched, line)
    }
  }
  return matched
}

// Shared watch descriptors: two subscriptions of one directory each hear its
// events as rename/change responses until one is removed. Removing the last one
// ends the watch, and a later subscription opens it again.
//
// @evidence contracts/testing.md#behavioral-verification Both subscription IDs receive a rename response for native creation and a change response for modification; after removal of ID 1, deletion responses for the file contain only ID 2 with type rename. Actual libuv execution and exact native descriptor identity are not observed.
// @evidence contracts/testing.md#independent-expectations The expected event types and subscription ids are literals from the helper protocol.
// @evidence contracts/testing.md#distinguishing-cases Native creation/modification are checked for both IDs; explicit removal followed by a sync barrier leaves only the remaining ID observing deletion. Exact response counts and physical descriptor sharing are not asserted.
// @evidence contracts/testing.md#execution-ownership TestSharedDescriptorsAndRemoval is a Go unit test built only on Linux: it runs the helper's Run in-process over pipes against a real inotify instance and a temporary directory, without starting a built binary.
func TestSharedDescriptorsAndRemoval(t *testing.T) {
  root := t.TempDir()
  s := start(t)
  s.add(1, root)
  s.add(2, root)

  file := filepath.Join(root, "a.ts")
  if err := os.WriteFile(file, []byte("x"), 0o644); err != nil {
    t.Fatal(err)
  }
  created := named(s.sync(100), "a.ts")
  if len(created) == 0 || created[0].Type != "rename" {
    t.Fatalf("creation: %+v", created)
  }
  for _, id := range []int64{1, 2} {
    found := false
    for _, line := range created {
      found = found || (line.ID == id && line.Type == "rename")
    }
    if !found {
      t.Fatalf("subscription %d missed the creation: %+v", id, created)
    }
  }

  if err := os.WriteFile(file, []byte("y"), 0o644); err != nil {
    t.Fatal(err)
  }
  modified := named(s.sync(101), "a.ts")
  if len(modified) == 0 || modified[0].Type != "change" {
    t.Fatalf("modification: %+v", modified)
  }
  for _, id := range []int64{1, 2} {
    found := false
    for _, line := range modified {
      found = found || (line.ID == id && line.Type == "change")
    }
    if !found {
      t.Fatalf("subscription %d missed the modification: %+v", id, modified)
    }
  }

  // Requests are served in order, so once this sync is answered the removal
  // has been applied, and the deletion below reaches only subscription 2.
  s.send(Request{Op: "remove", ID: 1})
  s.sync(150)
  if err := os.Remove(file); err != nil {
    t.Fatal(err)
  }
  removed := named(s.sync(102), "a.ts")
  if len(removed) == 0 {
    t.Fatal("the remaining subscription missed the removal")
  }
  for _, line := range removed {
    if line.ID != 2 || line.Type != "rename" {
      t.Fatalf("after removal: %+v", removed)
    }
  }

  // Without a subscription the directory is quiet. A new one hears it again.
  s.send(Request{Op: "remove", ID: 2})
  s.sync(151)
  later := filepath.Join(root, "b.ts")
  if err := os.WriteFile(later, []byte("x"), 0o644); err != nil {
    t.Fatal(err)
  }
  if lines := s.sync(103); len(lines) != 0 {
    t.Fatalf("without a subscription: %+v", lines)
  }
  s.add(3, root)
  if err := os.Remove(later); err != nil {
    t.Fatal(err)
  }
  if lines := named(s.sync(104), "b.ts"); len(lines) != 1 || lines[0].ID != 3 {
    t.Fatalf("after a new subscription: %+v", lines)
  }
}
