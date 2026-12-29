package linthost

import (
  "io/fs"
  "os"
  "path/filepath"
  "testing"
)

// listedEntry is one authored entry of a directory listing.
type listedEntry struct {
  fs.DirEntry
  name string
  mode fs.FileMode
}

func (e listedEntry) Name() string      { return e.name }
func (e listedEntry) Type() fs.FileMode { return e.mode }

// TestImportTargetsKeepWhatAResultRead verifies which names a directory listing
// decides alone, and which targets the index of a resident host drops.
//
//  1. Ask authored listings for a name they hold, one they lack and one the
//     filesystem may map to another entry.
//  2. Retain one of two targets. Remove the live one's file and
//     refresh. It becomes stale, and the other one's directory is gone.
//  3. Resolve one target again and a new one after a refresh that found no
//     change. Require one listing per directory (samchon/ttsc#2987).
//  4. Replace one reader, then release it without adding any new targets.
//
// @evidence contracts/testing.md#behavioral-verification The listing answers names, and the index resolves, retires and refreshes over real directories.
// @evidence contracts/testing.md#independent-expectations Windows drops a trailing dot or space and offers short names, and some filesystems ignore case or normal form, so such a name needs a question of its own.
// @evidence contracts/testing.md#distinguishing-cases An unreadable directory differs from an absent one, a live target from a dead one in another directory, and reader replacement from retirement.
// @evidence contracts/testing.md#execution-ownership Listings are authored in memory, so every system decides every name. Two directories on disk serve the index.
func TestImportTargetsKeepWhatAResultRead(t *testing.T) {
  entries := []fs.DirEntry{
    listedEntry{name: "Main.ts"},
    listedEntry{name: "folder", mode: fs.ModeDir},
    listedEntry{name: "link", mode: fs.ModeSymlink},
    listedEntry{name: "junction", mode: fs.ModeIrregular},
  }
  read := newDirectoryListing(entries, nil)
  for want, names := range map[entryKind][]string{
    entryFile:      {"Main.ts"},
    entryDirectory: {"folder"},
    entryMissing:   {"other.ts"},
    entryFollowed:  {"link", "junction", "main.ts", "other.", "other ", "OTHER~1", "a:b", "a/b", "a\\b", "\u00e9.ts"},
  } {
    for _, name := range names {
      if got := read.kind(name); got != want {
        t.Errorf("%q is %d in the listing, want %d", name, got, want)
      }
    }
  }
  for _, row := range []struct {
    name string
    err  error
    want entryKind
  }{
    {name: "empty", want: entryMissing},
    {name: "absent", err: fs.ErrNotExist, want: entryMissing},
    {name: "unreadable", err: fs.ErrPermission, want: entryFollowed},
  } {
    if got := newDirectoryListing(nil, row.err).kind("other."); got != row.want {
      t.Errorf("a name in an %s directory is %d, want %d", row.name, got, row.want)
    }
  }
  moved := append([]fs.DirEntry{listedEntry{name: "Main.ts", mode: fs.ModeDir}}, entries[1:]...)
  if newDirectoryListing(entries, nil).digest != read.digest || newDirectoryListing(moved, nil).digest == read.digest || newDirectoryListing(entries[1:], nil).digest == read.digest {
    t.Error("the digest must follow the names and kinds of the entries alone")
  }

  root := t.TempDir()
  live, dead := filepath.Join(root, "live", "one"), filepath.Join(root, "dead", "one")
  writeFile(t, live+".ts", "export {};\n")
  writeFile(t, dead+".ts", "export {};\n")
  index := newImportTargets()
  index.standalone = true
  kept, dropped := index.resolve(live), index.resolve(dead)
  if !kept.ok || !dropped.ok {
    t.Fatalf("targets = %+v and %+v, want two files", kept, dropped)
  }
  reader := cachedFileLint{observedIndex: index, observedTargets: []*importTarget{kept}}
  reader.countImports(1)
  // A failed lookup can share the retained parent or read a missing one.
  index.resolve(filepath.Join(filepath.Dir(live), "missing"))
  index.resolve(filepath.Join(root, "absent", "missing"))
  index.finishStandalone()
  if len(index.targets) != 1 || len(index.directories) != 1 || index.directories[filepath.Dir(live)] == nil {
    t.Fatalf("the cycle left %d targets and the directories %v", len(index.targets), index.directories)
  }
  if err := os.Remove(live + ".ts"); err != nil {
    t.Fatal(err)
  }
  index.refresh(1)
  if !kept.stale || index.version != 1 || index.resolve(live).ok {
    t.Errorf("a retained target did not follow its file: %+v at version %d", kept, index.version)
  }

  // The importers keep their object, with what now decides it.
  other := index.resolve(dead)
  other.followed = true
  before := index.work
  index.refresh(1)
  if index.resolve(dead) != other || other.followed || other.stale {
    t.Errorf("an equal answer kept %+v, want the object a listing decides", other)
  }
  // The refresh listed both directories, of which none changed. A target it
  // resolves again and one that is new find those listings.
  if index.resolve(filepath.Join(filepath.Dir(dead), "two")).ok {
    t.Error("an absent file is a target")
  }
  if listed, resolved := index.work.listings-before.listings, index.work.resolutions-before.resolutions; listed != len(index.directories) || listed != 2 || resolved != 2 {
    t.Errorf("a cycle listed directories %d times for %d of them and resolved %d targets, want 2 for 2 and 2", listed, len(index.directories), resolved)
  }

  reader.countImports(-1)
  reader.observedTargets = []*importTarget{other}
  reader.countImports(1)
  index.finishStandalone()
  reader.countImports(-1)
  reader.countImports(1)
  index.finishStandalone()
  if len(index.targets) != 1 || index.targets[dead] != other || len(index.directories) != 1 {
    t.Errorf("a replacement reader lost its answer or kept an unused directory")
  }
  reader.countImports(-1)
  index.finishStandalone()
  if len(index.targets) != 0 || len(index.directories) != 0 {
    t.Errorf("the final reader left %d targets and %d directories", len(index.targets), len(index.directories))
  }
}
