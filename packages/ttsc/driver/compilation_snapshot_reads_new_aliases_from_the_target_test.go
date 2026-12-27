package driver

import (
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
)

type snapshotReadCounter struct {
  linkedDisk
  reads int
}

func (d *snapshotReadCounter) ReadFile(path tspath.RootedFilePath) (string, bool) {
  d.reads++
  return d.linkedDisk.ReadFile(path)
}

// TestCompilationSnapshotReadsNewAliasesFromTheTarget verifies that learning
// a new spelling of a captured input costs no second text read (#3153).
//
//  1. Capture an existing target and an absent target, then change both.
//  2. Ask through two new links to the file and one to the former miss.
//  3. Check the captured spellings, then read a different source by link first.
//
// @evidence contracts/testing.md#behavioral-verification A backing disk counts every ReadFile while the snapshot resolves new aliases and records its answers.
// @evidence contracts/testing.md#independent-expectations Two direct questions and one new target require three reads. The captured text and absence survive subsequent disk changes.
// @evidence contracts/testing.md#distinguishing-cases Two links share one target. A link to a former miss contrasts with one to a file that the snapshot has never seen.
// @evidence contracts/testing.md#execution-ownership The test owns the memory disk and view. All questions are serial.
func TestCompilationSnapshotReadsNewAliasesFromTheTarget(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  disk := &snapshotReadCounter{linkedDisk: newLinkedDisk(root)}
  view := emptySnapshot(disk, "held")
  read := func(name, want string, exists bool) {
    t.Helper()
    path := root + "/" + name
    got, ok := view.ReadFile(tspath.RootedFilePath(path))
    if ok != exists || got != want {
      t.Errorf("%s: got %q %v, want %q %v", name, got, ok, want, exists)
    }
  }
  read("a.ts", "a", true)
  read("missing.ts", "", false)
  disk.files[root+"/a.ts"] = "new"
  disk.files[root+"/missing.ts"] = "created"
  alias := func(name, target, want string, exists bool) {
    t.Helper()
    path := root + "/" + name
    disk.links[path] = root + "/" + target
    disk.files[path] = disk.files[disk.links[path]]
    read(name, want, exists)
    key := view.key(path)
    got, held := view.data.Reads[key]
    if !held || got.OK != exists || got.Text != want || view.data.Realpaths[key] != disk.links[path] {
      t.Errorf("the snapshot did not capture %s", name)
    }
  }
  alias("link.ts", "a.ts", "a", true)
  alias("other.ts", "a.ts", "a", true)
  alias("later.ts", "missing.ts", "", false)
  if disk.reads != 2 {
    t.Errorf("captured targets cost %d disk reads, want 2", disk.reads)
  }
  alias("first.ts", "b.ts", "b", true)
  read("b.ts", "b", true)
  if disk.reads != 3 {
    t.Errorf("three distinct targets cost %d reads", disk.reads)
  }
}
