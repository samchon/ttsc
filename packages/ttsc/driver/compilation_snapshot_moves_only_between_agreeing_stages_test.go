package driver

import (
  "encoding/json"
  "fmt"
  "os"
  "path/filepath"
  "slices"
  "testing"

  "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// linkedDisk is a memory disk whose links and times a case declares.
type linkedDisk struct {
  *memoryFS
  links map[string]string
  times map[string]*compilationSnapshotInfo
}

func (d linkedDisk) Realpath(path tspath.RootedPath) tspath.RootedPath {
  if target, linked := d.links[string(path)]; linked {
    return tspath.RootedPath(target)
  }
  return path
}

func (d linkedDisk) Stat(path tspath.RootedPath) vfs.FileInfo {
  if info := d.times[string(path)]; info != nil {
    return info
  }
  return nil
}

// newLinkedDisk returns a.ts, link.ts that leads to it, b.ts, c.ts and
// lib/x.ts below root, each holding its own letter.
func newLinkedDisk(root string) linkedDisk {
  return linkedDisk{
    memoryFS: &memoryFS{files: map[string]string{
      root + "/a.ts": "a", root + "/link.ts": "a", root + "/b.ts": "b", root + "/c.ts": "c", root + "/lib/x.ts": "x",
    }},
    links: map[string]string{root + "/link.ts": root + "/a.ts"},
    times: map[string]*compilationSnapshotInfo{root + "/a.ts": {Filename: "a.ts", Length: 1}},
  }
}

// emptySnapshot is the view of a stage that has asked disk nothing yet.
func emptySnapshot(disk vfs.FS, id string) *compilationSnapshotFS {
  return &compilationSnapshotFS{
    FS: disk, caseSensitivity: vfs.CaseSensitivityOf(disk), publish: true,
    data: compilationSnapshotData{
      Version: 1, ID: id,
      Reads: map[string]compilationSnapshotRead{}, Files: map[string]bool{}, Directories: map[string]bool{},
      Entries: map[string]vfs.Entries{}, Realpaths: map[string]string{}, Stats: map[string]*compilationSnapshotInfo{},
    },
  }
}

// TestCompilationSnapshotMovesOnlyBetweenAgreeingStages verifies when a kept
// Program follows an edit under a new invocation's document, and what it still
// remembers when it is built again.
//
// The Program and the invocation's earlier stages must have compiled one state.
// A view that moves past a contradiction mixes two states in one output. One
// that refuses every edit loads the project for each save.
//
//  1. Hold a stage's answers, change the disk, and let an earlier stage of the
//     next invocation ask some questions: require the move, with the new text
//     under both names of the file, or a refusal that leaves the view unmoved.
//  2. Renew a moved view for one file: require that file's old text, every answer
//     of the invocation, and the disk's state for everything else.
//  3. Edit a target, add an alias and renew with a different link. Check stat
//     answers under each spelling and the work of repeated single edits.
//
// @evidence contracts/testing.md#behavioral-verification Calls the advance and renewal of the snapshot view over a memory disk and a document another view wrote.
// @evidence contracts/testing.md#independent-expectations The authored texts and links before and after the change state each answer.
// @evidence contracts/testing.md#distinguishing-cases Each refused row changes one answer both stages hold; its accepted neighbour changes one that only the kept stage holds, or the certified file.
// @evidence contracts/testing.md#execution-ownership In-package Go unit; the documents are small files in a private temporary folder and no process starts.
func TestCompilationSnapshotMovesOnlyBetweenAgreeingStages(t *testing.T) {
  t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "0")
  root := tspath.NormalizePath(t.TempDir())
  file := func(name string) tspath.RootedFilePath { return tspath.RootedFilePath(root + "/" + name) }
  path := func(name string) tspath.RootedPath { return tspath.RootedPath(root + "/" + name) }
  folder := func(name string) tspath.RootedDirectoryPath {
    return tspath.RootedDirectoryPath(root + "/" + name)
  }
  document := func(stage *compilationSnapshotFS) string {
    t.Helper()
    text, err := json.Marshal(stage.data)
    if err != nil {
      t.Fatal(err)
    }
    name := filepath.Join(t.TempDir(), "inputs.json")
    if err := os.WriteFile(name, text, 0o600); err != nil {
      t.Fatal(err)
    }
    return name
  }
  hold := func(disk linkedDisk) *compilationSnapshotFS {
    held := emptySnapshot(disk, "held")
    for _, name := range []string{"a.ts", "link.ts", "b.ts", "c.ts"} {
      held.ReadFile(file(name))
    }
    held.FileExists(file("none.ts"))
    held.DirectoryExists(folder("later"))
    held.GetAccessibleEntries(folder("lib"))
    return held
  }
  read := func(view *compilationSnapshotFS, name string) string {
    text, _ := view.ReadFile(file(name))
    return text
  }

  edit := func(disk linkedDisk) { disk.files[root+"/a.ts"], disk.files[root+"/link.ts"] = "new", "new" }
  silent := func(*compilationSnapshotFS) {}
  for _, row := range []struct {
    name    string
    change  func(linkedDisk)
    earlier func(*compilationSnapshotFS)
    paths   []string
    moves   bool
  }{
    {"the edited file", edit, silent, []string{"a.ts"}, true},
    {"the edited file under its link", edit, silent, []string{"link.ts"}, true},
    {"an earlier stage that read the edit", edit, func(stage *compilationSnapshotFS) {
      stage.ReadFile(file("a.ts"))
      stage.ReadFile(file("link.ts"))
      stage.ReadFile(file("b.ts"))
    }, []string{"a.ts"}, true},
    {"another file no earlier stage read", func(disk linkedDisk) {
      edit(disk)
      disk.files[root+"/b.ts"] = "other"
    }, silent, []string{"a.ts"}, true},
    {"another file an earlier stage read", func(disk linkedDisk) {
      edit(disk)
      disk.files[root+"/b.ts"] = "other"
    }, func(stage *compilationSnapshotFS) { stage.ReadFile(file("b.ts")) }, []string{"a.ts"}, false},
    {"an edit the caller did not name", edit, func(stage *compilationSnapshotFS) { stage.ReadFile(file("a.ts")) }, []string{"b.ts"}, false},
    {"a created file", func(disk linkedDisk) {
      edit(disk)
      disk.files[root+"/none.ts"] = "made"
    }, func(stage *compilationSnapshotFS) { stage.FileExists(file("none.ts")) }, []string{"a.ts"}, false},
    {"a created folder", func(disk linkedDisk) {
      edit(disk)
      disk.files[root+"/later/y.ts"] = "y"
    }, func(stage *compilationSnapshotFS) { stage.DirectoryExists(folder("later")) }, []string{"a.ts"}, false},
    {"a new file of a listed folder", func(disk linkedDisk) {
      edit(disk)
      disk.files[root+"/lib/y.ts"] = "y"
    }, func(stage *compilationSnapshotFS) { stage.GetAccessibleEntries(folder("lib")) }, []string{"a.ts"}, false},
    {"a new folder of a listed folder", func(disk linkedDisk) {
      edit(disk)
      disk.files[root+"/lib/deep/y.ts"] = "y"
    }, func(stage *compilationSnapshotFS) { stage.GetAccessibleEntries(folder("lib")) }, []string{"a.ts"}, false},
    {"a link that leads elsewhere", func(disk linkedDisk) {
      edit(disk)
      disk.links[root+"/b.ts"] = root + "/c.ts"
    }, func(stage *compilationSnapshotFS) { stage.Realpath(path("b.ts")) }, []string{"a.ts"}, false},
    {"the edited file as a link", func(disk linkedDisk) {
      edit(disk)
      disk.links[root+"/a.ts"] = root + "/b.ts"
    }, silent, []string{"a.ts"}, false},
    // The stage knows the file's text through a link and never asked where the
    // file itself leads.
    {"the edited file as a link since a stage read it", edit, func(stage *compilationSnapshotFS) {
      stage.ReadFile(file("link.ts"))
      stage.FS.(linkedDisk).links[root+"/a.ts"] = root + "/b.ts"
    }, []string{"a.ts"}, false},
    {"the edited file removed", func(disk linkedDisk) { disk.remove(root + "/a.ts") }, silent, []string{"a.ts"}, false},
  } {
    disk := newLinkedDisk(root)
    held := hold(disk)
    row.change(disk)
    stage := emptySnapshot(disk, "next")
    row.earlier(stage)
    var paths []tspath.RootedFilePath
    for _, name := range row.paths {
      paths = append(paths, file(name))
    }
    next := document(stage)
    texts, moved := held.advance(next, paths, disk)
    if moved != row.moves {
      t.Errorf("%s: moved %v, want %v", row.name, moved, row.moves)
      continue
    }
    want, id, name := "a", "held", ""
    if row.moves {
      want, id, name = "new", "next", next
      if !slices.Equal(texts, []string{"new"}) {
        t.Errorf("%s: returned %q", row.name, texts)
      }
    }
    if held.data.ID != id || held.path != name || held.publish == row.moves || read(held, "a.ts") != want || read(held, "link.ts") != want || read(held, "b.ts") != "b" {
      t.Errorf("%s: the view is %s at %q, publishes %v, reads %q %q %q", row.name, held.data.ID, held.path, held.publish, read(held, "a.ts"), read(held, "link.ts"), read(held, "b.ts"))
    }
  }

  // The document's text wins over a disk that moved again, under both names of
  // the file whichever was edited.
  for _, name := range []string{"a.ts", "link.ts"} {
    disk := newLinkedDisk(root)
    held := hold(disk)
    edit(disk)
    stage := emptySnapshot(disk, "next")
    stage.ReadFile(file(name))
    next := document(stage)
    disk.files[root+"/a.ts"], disk.files[root+"/link.ts"] = "later", "later"
    if _, moved := held.advance(next, []tspath.RootedFilePath{file(name)}, disk); !moved || read(held, "a.ts") != "new" || read(held, "link.ts") != "new" {
      t.Errorf("%s of the document: moved %v, a.ts reads %q and link.ts %q", name, moved, read(held, "a.ts"), read(held, "link.ts"))
    }
  }
  disk := newLinkedDisk(root)
  held := hold(disk)
  edit(disk)
  stage := emptySnapshot(disk, "next")
  stage.ReadFile(file("a.ts"))
  stage.ReadFile(file("lib/x.ts"))
  stage.FileExists(file("lib/x.ts"))
  stage.DirectoryExists(folder("lib"))
  stage.GetAccessibleEntries(folder("lib"))
  stage.Realpath(path("link.ts"))
  stage.Stat(path("a.ts"))
  next := document(stage)
  disk.files[root+"/a.ts"] = "later"
  if texts, moved := held.advance(next, []tspath.RootedFilePath{file("a.ts")}, disk); !moved || !slices.Equal(texts, []string{"new"}) {
    t.Fatalf("an edit after the earlier stage: %q %v", texts, moved)
  }
  if _, moved := held.advance(filepath.Join(root, "absent.json"), nil, disk); moved {
    t.Error("a missing document moved the view")
  }
  t.Run("publishing stage", func(t *testing.T) {
    t.Setenv("TTSC_COMPILATION_SNAPSHOT_PUBLISH", "1")
    if _, moved := held.advance(next, nil, disk); moved {
      t.Error("a stage that publishes moved the view")
    }
  })

  disk.files[root+"/b.ts"], disk.files[root+"/c.ts"], disk.files[root+"/none.ts"] = "b2", "c2", "made"
  disk.links[root+"/b.ts"], disk.links[root+"/link.ts"] = root+"/c.ts", root+"/c.ts"
  disk.remove(root + "/lib/x.ts")
  delete(disk.times, root+"/a.ts")
  held.renew([]tspath.RootedFilePath{file("b.ts")})
  for name, want := range map[string]string{"a.ts": "new", "b.ts": "b", "c.ts": "c2", "none.ts": "made", "lib/x.ts": "x"} {
    if text := read(held, name); text != want {
      t.Errorf("renewed: %s reads %q, want %q", name, text, want)
    }
  }
  if !held.FileExists(file("none.ts")) || !held.FileExists(file("lib/x.ts")) || !held.DirectoryExists(folder("lib")) {
    t.Error("renewed: an answer is neither the disk's nor the invocation's")
  }
  if entries := held.GetAccessibleEntries(folder("lib")); !slices.Equal(entries.Files, []string{"x.ts"}) {
    t.Errorf("renewed: lib lists %q", entries.Files)
  }
  if held.Realpath(path("b.ts")) != path("b.ts") || held.Realpath(path("link.ts")) != path("a.ts") {
    t.Errorf("renewed: b.ts leads to %s and link.ts to %s", held.Realpath(path("b.ts")), held.Realpath(path("link.ts")))
  }
  if info := held.Stat(path("a.ts")); info == nil || info.Size() != 1 {
    t.Errorf("renewed: a.ts is %v", info)
  }
  if held.data.ID != "next" || held.data.Version != 1 {
    t.Errorf("renewed: the view is %q of version %d", held.data.ID, held.data.Version)
  }

  t.Run("alias metadata", func(t *testing.T) {
    disk := newLinkedDisk(root)
    held := emptySnapshot(disk, "held")
    held.ReadFile(file("a.ts"))
    next := document(emptySnapshot(disk, "next"))
    size := func(name string, length int64) {
      disk.times[root+"/"+name] = &compilationSnapshotInfo{Filename: name, Length: length}
    }
    expect := func(name string, want int64) {
      t.Helper()
      if info := held.Stat(path(name)); info == nil || info.Size() != want {
        t.Errorf("stale snapshot stat for %s: %v, want size %d", name, info, want)
      }
    }
    move := func(name string) {
      t.Helper()
      if _, ok := held.advance(next, []tspath.RootedFilePath{file(name)}, disk); !ok {
        t.Fatal("refused body edit")
      }
    }
    size("link.ts", 1)
    size("b.ts", 1)
    for _, name := range []string{"a.ts", "link.ts", "b.ts"} {
      expect(name, 1)
      size(name, 3)
    }
    edit(disk)
    move("a.ts")
    expect("a.ts", 3)
    expect("link.ts", 3)
    expect("b.ts", 1)
    disk.links[root+"/more.ts"] = root + "/a.ts"
    size("more.ts", 3)
    expect("more.ts", 3)
    size("more.ts", 4)
    disk.files[root+"/a.ts"] = "four"
    move("a.ts")
    expect("more.ts", 4)
    held.renew(nil)
    disk.links[root+"/more.ts"] = root + "/b.ts"
    for _, name := range []string{"a.ts", "link.ts", "b.ts", "more.ts"} {
      held.Stat(path(name))
    }
    size("more.ts", 5)
    disk.files[root+"/b.ts"] = "three"
    move("b.ts")
    expect("more.ts", 5)
  })
  t.Run("alias work", func(t *testing.T) {
    disk := newLinkedDisk(root)
    disk.folds = true
    next := document(emptySnapshot(disk, "next"))
    work := func(count int) float64 {
      held := emptySnapshot(disk, "held")
      for i := range count {
        name := fmt.Sprintf("Other%d.ts", i)
        disk.files[root+"/"+name] = "x"
        held.ReadFile(file(name))
      }
      return testing.AllocsPerRun(5, func() {
        if _, ok := held.advance(next, []tspath.RootedFilePath{file("a.ts")}, disk); !ok {
          t.Fatal("refused equal save")
        }
      })
    }
    if small, large := work(0), work(512); large > small+8 {
      t.Errorf("single edit revisited unrelated names: %.0f vs %.0f allocations", small, large)
    }
  })
}
