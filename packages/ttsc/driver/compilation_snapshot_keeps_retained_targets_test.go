package driver

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestCompilationSnapshotKeepsRetainedTargets verifies that a retained link
// and a new spelling of its target read one captured text (#3269).
//
//  1. Read a source through a link and also read an unrelated source.
//  2. Keep only the link. Ask for the changed target and another link in
//     either order and count reads of the backing disk.
//  3. Drop the last link and require the next view to see the new text.
//
// @evidence contracts/testing.md#behavioral-verification The snapshot reads a memory disk through its ordinary file and link operations before and after renewal.
// @evidence contracts/testing.md#independent-expectations The retained source had text a. Only the unrelated file needs a new read until the last member leaves.
// @evidence contracts/testing.md#distinguishing-cases Both a direct read and a new link can be first after renewal. The unrelated file and final renewal expose excess retention.
// @evidence contracts/testing.md#execution-ownership Each row owns a memory disk and counter. No native link or process is needed.
func TestCompilationSnapshotKeepsRetainedTargets(t *testing.T) {
  t.Parallel()
  for _, first := range []string{"a.ts", "other.ts"} {
    t.Run(first, func(t *testing.T) {
      root := newMemoryProject(t)
      disk := &snapshotReadCounter{linkedDisk: newLinkedDisk(root)}
      view := emptySnapshot(disk, "held")
      file := func(name string) tspath.RootedFilePath { return tspath.RootedFilePath(root + "/" + name) }
      read := func(name, want string) {
        t.Helper()
        if got, ok := view.ReadFile(file(name)); !ok || got != want {
          t.Errorf("%s: got %q %v, want %q", name, got, ok, want)
        }
      }
      read("link.ts", "a")
      read("b.ts", "b")
      view.renew([]tspath.RootedFilePath{file("link.ts")})
      disk.links[root+"/other.ts"] = root + "/a.ts"
      for _, name := range []string{"link.ts", "a.ts", "other.ts", "b.ts"} {
        disk.files[root+"/"+name] = "new"
      }
      read(first, "a")
      read("link.ts", "a")
      read("a.ts", "a")
      read("other.ts", "a")
      if disk.reads != 2 {
        t.Errorf("renewal discarded a retained target: %d reads, want 2", disk.reads)
      }
      read("b.ts", "new")
      view.renew(nil)
      read("a.ts", "new")
      read("link.ts", "new")
      if disk.reads != 4 {
        t.Errorf("after retirement: %d reads, want 4", disk.reads)
      }
    })
  }
}
