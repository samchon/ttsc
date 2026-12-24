package compiler

import (
  "fmt"
  "runtime"
  "testing"

  innerast "github.com/microsoft/TypeScript/tsc/internal/ast"
  innertspath "github.com/microsoft/TypeScript/tsc/internal/tspath"
)

// TestParsedFileCacheDropsFilesNobodyKeeps verifies that a resident host's cache
// does not grow with the names its watch has seen (samchon/ttsc#2601).
//
//  1. Store a file that stays in use, then another version of it that does not.
//  2. Store thousands of files under new names that nobody keeps, as a watch does
//     whose sources are renamed again and again.
//  3. Require the number of names to stay below the size that starts a sweep, and
//     the file in use to be found still.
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
  used := &innerast.SourceFile{}
  cache.store(options("used.ts"), used)
  cache.store(options("used.ts"), &innerast.SourceFile{})
  for index := range names {
    cache.store(options(fmt.Sprintf("renamed%d.ts", index)), &innerast.SourceFile{})
    if index%512 == 0 {
      runtime.GC()
    }
    if len(cache.files) > limit {
      t.Fatalf("%d names after %d files nobody keeps", len(cache.files), index+1)
    }
  }
  versions := cache.lookup(options("used.ts"))
  if len(versions.older) != 1 || versions.older[0].Value() != used {
    t.Error("the sweep dropped a file in use")
  }
  runtime.KeepAlive(used)
}
