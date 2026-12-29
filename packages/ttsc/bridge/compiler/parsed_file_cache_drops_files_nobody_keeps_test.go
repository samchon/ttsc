package compiler

import (
  "fmt"
  "runtime"
  "slices"
  "testing"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  innertspath "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// TestParsedFileCacheDropsFilesNobodyKeeps verifies that a resident host's cache
// does not grow with the names its watch has seen (samchon/ttsc#2601).
//
//  1. Keep two versions of a source in use among short-lived versions.
//     Hold a reader's snapshot of the list before collection (#3158).
//  2. Store thousands of files under new names that nobody keeps, as a watch does
//     whose sources are renamed again and again.
//  3. Require the number of names to stay below the size that starts a sweep, and
//     both survivors to be found in order and the reader's list to stay intact.
//
// @evidence contracts/testing.md#behavioral-verification The cache's own store and lookup run, and the collector ends the files.
// @evidence contracts/testing.md#independent-expectations The limit is twice the least size a sweep counts with, far below the authored number of names.
// @evidence contracts/testing.md#distinguishing-cases A cache that never sweeps keeps every name, and one that looks only at the latest version loses the file in use.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over empty files in memory; no process starts and no disk is read.
func TestParsedFileCacheDropsFilesNobodyKeeps(t *testing.T) {
  const names, limit = 8192, 2048
  options := func(name string) innerast.SourceFileParseOptions {
    return innerast.SourceFileParseOptions{FileName: innertspath.RootedFilePathFromAbsolute("/project/" + name)}
  }
  cache := NewParsedFileCache()
  key := options("used.ts")
  files := make([]*innerast.SourceFile, 32)
  for i := range files {
    files[i] = &innerast.SourceFile{}
    cache.store(key, files[i])
  }
  // A second report of the newest version adds none.
  cache.store(key, files[len(files)-1])
  oldest, newer := files[0], files[16]
  gap, single := options("gap.ts"), options("single.ts")
  cache.store(gap, oldest)
  cache.store(gap, files[1])
  cache.store(gap, newer)
  cache.store(single, files[1])
  cache.store(single, newer)
  reader := cache.lookup(key)
  saved := slices.Clone(reader.older)
  runtime.KeepAlive(files)
  files = nil
  for index := range names {
    cache.store(options(fmt.Sprintf("renamed%d.ts", index)), &innerast.SourceFile{})
    if index%512 == 0 {
      runtime.GC()
    }
    if len(cache.files) > limit {
      t.Fatalf("%d names after %d files nobody keeps", len(cache.files), index+1)
    }
  }
  versions := cache.lookup(key)
  if versions.latest.Value() != newer || len(versions.older) != 1 || versions.older[0].Value() != oldest {
    t.Errorf("mixed cache key retained %d older handles, want only the oldest behind the newer live tree", len(versions.older))
  }
  if len(saved) != 31 || !slices.Equal(reader.older, saved) {
    t.Error("the sweep rewrote the list held by an earlier reader")
  }
  if current := cache.lookup(gap); current.latest.Value() != newer || len(current.older) != 1 || current.older[0].Value() != oldest {
    t.Error("the sweep missed a gap behind a live latest tree")
  }
  if current := cache.lookup(single); current.latest.Value() != newer || len(current.older) != 0 {
    t.Error("the sweep retained the only dead predecessor")
  }
  runtime.KeepAlive(oldest)
  runtime.KeepAlive(newer)
}
