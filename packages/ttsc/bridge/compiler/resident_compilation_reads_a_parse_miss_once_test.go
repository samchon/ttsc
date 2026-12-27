package compiler_test

import (
  "runtime"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/ast"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationReadsAParseMissOnce verifies that parsing after a
// cache miss uses the bytes that missed, including on a full reload.
//
//  1. Read a source through a previous Program and a cache of live versions.
//  2. Change the body, restore an older version and remove the file. Count
//     reads, check tree identity and let a custom host answer a miss.
//  3. Save another edit during a reload and require it on the next cycle.
//  4. Add or remove a root after a member in the same report and require
//     the same single observation across the resulting config reload.
//
// @evidence contracts/testing.md#behavioral-verification The real lending and sharing hosts and the resident compiler read from a disk that records each read.
// @evidence contracts/testing.md#independent-expectations A request needs only one observation. The first body is numeric and the later string cannot satisfy the numeric reader.
// @evidence contracts/testing.md#distinguishing-cases Cold, warm, older, changed and absent sources cover nested caches. A custom loader can supply a different tree. A second save remains observable.
// @evidence contracts/testing.md#execution-ownership An in-memory filesystem controls the save between calls. No child process or native watcher runs.
func TestResidentCompilationReadsAParseMissOnce(t *testing.T) {
  project := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  compile := func(change ResidentChange, fails bool) {
    t.Helper()
    result := project.host.Compile(change)
    if result.Declined || (result.Status != 0) != fails {
      t.Errorf("declined=%v status=%d want failure=%v output=%s", result.Declined, result.Status, fails, result.Output)
    }
  }
  compile(ResidentChange{}, false)
  value := "/project/src/value.ts"
  original := project.program().GetSourceFile(tspath.RootedFilePathFromAbsolute(value))
  options := original.ParseOptions()
  root := tspath.RootedDirectoryPathFromAbsolute("/project")
  host := NewHost(root, project.disk, root)
  shared := ShareParsedFiles(NewParsedFileCache(), host)
  lent, release := LendParsedFiles(project.program(), shared)
  defer release()
  once := func(step string) {
    t.Helper()
    reads := 0
    for _, action := range project.disk.asked {
      if action == "read "+value {
        reads++
      }
    }
    if reads != 1 {
      t.Errorf("%s read the source %d times, want one", step, reads)
    }
  }
  ask := func(step string, loader CompilerHost, version int) *ast.SourceFile {
    t.Helper()
    project.edit("src/value.ts", version)
    project.disk.asked = nil
    file := loader.GetSourceFile(options)
    once(step)
    if version < 0 {
      if file != nil {
        t.Errorf("%s returned a deleted source", step)
      }
    } else if file == nil || file.Text() != residentSources["src/value.ts"][version] {
      t.Fatalf("%s returned the wrong source", step)
    }
    return file
  }
  first := ask("cold", shared, 1)
  if ask("lent", lent, 0) != original || ask("shared", lent, 1) != first {
    t.Error("lost a live parse")
  }
  second := ask("stacked miss", lent, 2)
  if ask("older", shared, 1) != first {
    t.Error("lost an older version")
  }
  ask("missing", lent, -1)
  runtime.KeepAlive(second)
  custom := &customSourceLoader{CompilerHost: host, answer: original}
  wrapped, done := LendParsedFiles(project.program(), custom)
  project.edit("src/value.ts", 1)
  if wrapped.GetSourceFile(options) != original || custom.calls != 1 {
    t.Error("bypassed custom source loader")
  }
  done()

  project.disk.asked = nil
  project.disk.overtaken = map[string]string{value: residentSources["src/value.ts"][2]}
  compile(ResidentChange{Invalidate: true}, false)
  project.disk.overtaken = nil
  once("reload")
  compile(ResidentChange{Complete: true, Paths: []string{value}}, true)

  for _, version := range []int{1, -1} {
    project.edit("src/value.ts", 1)
    added := project.edit("src/barrel.ts", version)
    project.disk.asked = nil
    project.disk.overtaken = map[string]string{value: residentSources["src/value.ts"][2]}
    compile(ResidentChange{Complete: true, Paths: []string{value, added}}, false)
    project.disk.overtaken = nil
    once("mixed reload")
    if present := project.program().GetSourceFile(tspath.RootedFilePathFromAbsolute(added)) != nil; present != (version == 1) {
      t.Errorf("membership after edit %d: present=%v", version, present)
    }
    compile(ResidentChange{Complete: true, Paths: []string{value}}, true)
  }
}

type customSourceLoader struct {
  CompilerHost
  answer *ast.SourceFile
  calls  int
}

func (h *customSourceLoader) GetSourceFile(ast.SourceFileParseOptions) *ast.SourceFile {
  h.calls++
  return h.answer
}
