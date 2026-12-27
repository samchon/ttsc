package configevaluations

import (
  "os"
  "path/filepath"
  "runtime"
  "slices"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver/windowsjunction"
)

// TestPhysicalLocationsFollowParentAfterLink verifies that a parent step
// follows the destination of the preceding link (#3238).
//
//  1. Link to a directory with a different parent and put a decoy nearby.
//  2. Name the destination through a second link and record the route.
//  3. Delete the real destination and require the same creation location.
//
// @evidence contracts/testing.md#behavioral-verification The event visitor and terminal lookups resolve two native links before and after deletion.
// @evidence contracts/testing.md#independent-expectations The authored target lives below other. The lexical sibling contains a different file.
// @evidence contracts/testing.md#distinguishing-cases POSIX link text contains a parent step. Windows junctions use absolute targets and test the same two-hop route.
// @evidence contracts/testing.md#execution-ownership This Go unit owns the directory and links. It opens no watcher or external process.
func TestPhysicalLocationsFollowParentAfterLink(t *testing.T) {
  root, err := filepath.EvalSymlinks(t.TempDir())
  if err != nil {
    t.Fatal(err)
  }
  sub := filepath.Join(root, "other", "sub")
  if err := os.MkdirAll(sub, 0o755); err != nil {
    t.Fatal(err)
  }
  pivot, outer := filepath.Join(root, "pivot"), filepath.Join(root, "outer")
  target := filepath.Join(root, "other", "data.ts")
  name := outer
  if runtime.GOOS == "windows" {
    if err := windowsjunction.Create(pivot, filepath.Dir(sub)); err != nil {
      t.Fatal(err)
    }
    if err := windowsjunction.Create(outer, pivot); err != nil {
      t.Fatal(err)
    }
    name = filepath.Join(outer, "data.ts")
    pivot = filepath.Join(pivot, "data.ts")
  } else {
    if err := os.Symlink(sub, pivot); err != nil {
      t.Fatal(err)
    }
    if err := os.Symlink("pivot/../data.ts", outer); err != nil {
      t.Fatal(err)
    }
  }
  decoy := filepath.Join(root, "data.ts")
  for _, file := range []string{target, decoy} {
    if err := os.WriteFile(file, nil, 0o644); err != nil {
      t.Fatal(err)
    }
  }
  for _, missing := range []bool{false, true} {
    if missing {
      if err := os.Remove(target); err != nil {
        t.Fatal(err)
      }
    }
    var visited []string
    VisitPhysicalLocations(name, func(path string) { visited = append(visited, path) })
    if !slices.Contains(visited, target) || !slices.Contains(visited, pivot) || slices.Contains(visited, decoy) {
      t.Errorf("lost physical destination: missing=%t visited=%q", missing, visited)
    }
    if got := PhysicalLocation(name); got == nil || *got != target {
      t.Errorf("wrong creation location for %s", name)
    }
    if got := PhysicalPath(name); missing != (got == nil) || got != nil && *got != target {
      t.Errorf("wrong existence proof for %s", name)
    }
  }
}
