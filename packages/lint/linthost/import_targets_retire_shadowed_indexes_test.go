package linthost

import (
  "os"
  "path/filepath"
  "testing"
)

// TestImportTargetsRetireShadowedIndexes verifies which directories a standalone
// host still needs after a file takes precedence over a directory's index.
//
//  1. Resolve a directory, alone and beside an import of a file inside it.
//  2. Add a file that wins over the index, then change the directory. Only the
//     inner import should need another lookup.
//  3. Remove the winner. The import must follow the current index again.
//  4. Create and remove an empty directory. An unchanged miss must also give
//     up the listing once it no longer needs it.
//
// @evidence contracts/testing.md#behavioral-verification The resident index refreshes real imports and counts directory listings and resolutions across edits.
// @evidence contracts/testing.md#independent-expectations A sibling file wins before any index. Only a query inside the directory can then depend on its entries.
// @evidence contracts/testing.md#distinguishing-cases A sole reader leaves no work, a second reader must see its file disappear, and an empty folder changes the search without changing its result.
// @evidence contracts/testing.md#execution-ownership Each case owns a temporary tree and one standalone index. No Program or file watcher is needed.
func TestImportTargetsRetireShadowedIndexes(t *testing.T) {
  for _, row := range []struct {
    name   string
    shared bool
  }{
    {name: "sole reader"},
    {name: "shared directory", shared: true},
  } {
    t.Run(row.name, func(t *testing.T) {
      folder := filepath.Join(t.TempDir(), "folder")
      peer := filepath.Join(folder, "peer")
      entry := filepath.Join(folder, "index.ts")
      writeFile(t, entry, "")
      if row.shared {
        writeFile(t, peer+".ts", "")
      }
      index := newImportTargets()
      first := index.resolve(folder)
      if !first.ok || first.path != entry {
        t.Fatalf("initial import = %+v, want %q", first, entry)
      }
      var inner *importTarget
      if row.shared {
        inner = index.resolve(peer)
        if !inner.ok || inner.path != peer+".ts" {
          t.Fatalf("inner import = %+v, want %q", inner, peer+".ts")
        }
      }

      writeFile(t, folder+".ts", "")
      index.refresh(2)
      winner := index.resolve(folder)
      if !first.stale || !winner.ok || winner.path != folder+".ts" {
        t.Fatalf("after shadowing = %+v, old index stale = %t", winner, first.stale)
      }
      before := index.work
      fallback := filepath.Join(folder, "index.tsx")
      if err := os.Rename(entry, fallback); err != nil {
        t.Fatal(err)
      }
      listings, resolutions := 1, 0
      if row.shared {
        if err := os.Remove(peer + ".ts"); err != nil {
          t.Fatal(err)
        }
        listings, resolutions = 2, 1
      }
      index.refresh(2)
      if got := index.work.resolutions - before.resolutions; got != resolutions {
        t.Errorf("shadowed index still resolved the import: %d resolutions, want %d", got, resolutions)
      }
      if got := index.work.listings - before.listings; got != listings {
        t.Errorf("listed %d directories, want %d", got, listings)
      }
      if winner.stale || index.resolve(folder) != winner {
        t.Error("an edit inside the directory displaced the winning file")
      }
      if row.shared && (!inner.stale || index.resolve(peer).ok) {
        t.Error("the inner import missed the removal of its file")
      }

      if err := os.Remove(folder + ".ts"); err != nil {
        t.Fatal(err)
      }
      index.refresh(2)
      if got := index.resolve(folder); !winner.stale || !got.ok || got.path != fallback {
        t.Errorf("after removing the file = %+v, want %q and a stale file", got, fallback)
      }
    })
  }

  folder := filepath.Join(t.TempDir(), "absent")
  index := newImportTargets()
  miss := index.resolve(folder)
  if err := os.Mkdir(folder, 0o755); err != nil {
    t.Fatal(err)
  }
  index.refresh(2)
  if err := os.Remove(folder); err != nil {
    t.Fatal(err)
  }
  index.refresh(2)
  before := index.work
  index.refresh(2)
  if miss.ok || miss.stale || index.resolve(folder) != miss || index.version != 0 {
    t.Errorf("an empty directory changed the missing import: %+v at version %d", miss, index.version)
  }
  if got := index.work.listings - before.listings; got != 1 {
    t.Errorf("listed %d directories after the empty directory left, want just the parent", got)
  }
}
