package linthost

import (
  "fmt"
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// TestChangedSourcesShareBatchReads verifies that lint compares and parses
// each reported source from one reading per batch (samchon/ttsc#3146).
//
//  1. Load 65 independent modules and count reads and generation hosts.
//  2. Repeat one changed path and then report an equal save.
//  3. Change all 65 bodies and check every resulting tree.
//  4. Edit the first module again and require the new text.
//
// @evidence contracts/testing.md#behavioral-verification An injected disk counts reads and a process counts the compiler hosts used to advance the actual Program.
// @evidence contracts/testing.md#independent-expectations One changed body needs one host, equal text needs none and 65 changes cross the 64-copy budget in one load.
// @evidence contracts/testing.md#distinguishing-cases Duplicate names, repeated text and a later change to the same name separate batch reuse from stale retention.
// @evidence contracts/testing.md#execution-ownership The unit owns the in-memory modules, process and counters and closes the Program.
func TestChangedSourcesShareBatchReads(t *testing.T) {
  root := memoryProjectRoot(t)
  names, paths := make([]string, 65), make([]string, 65)
  files := map[string]string{}
  for i := range paths {
    name := fmt.Sprintf("member%d.ts", i)
    names[i] = fmt.Sprintf("%q", name)
    paths[i] = filepath.Join(root, name)
    files[name] = "export const value = 0;"
  }
  files["tsconfig.json"] = `{"compilerOptions":{"types":[],"noLib":true},"files":[` + strings.Join(names, ",") + `]}`
  hosts := 0
  process := &lintProcess{wrapHost: func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
    hosts++
    return host
  }}
  p, diagnostics, err := loadMemoryProgram(t, root, files, loadProgramOptions{process: process, forceNoEmit: true, recordLookups: true})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %+v", err, diagnostics)
  }
  t.Cleanup(p.close)
  disk := &batchProbeDisk{FS: p.sourceDisk(), reads: make(map[shimtspath.RootedFilePath]*atomic.Int32)}
  p.sourceFS = disk
  for _, path := range paths {
    file := p.sourceFileByPath(path)
    if file == nil {
      t.Fatalf("missing member %s", path)
    }
    disk.reads[file.FileName()] = new(atomic.Int32)
  }
  check := func(label, text string, count, generations, reloads int) {
    t.Helper()
    hosts = 0
    disk.text = text
    updates, loads, ok := p.applyChangedSources(append(paths[:count:count], paths[0]), nil)
    if !ok || loads != reloads || updates != count-reloads {
      t.Errorf("%s updates=%d loads=%d accepted=%v", label, updates, loads, ok)
    }
    if hosts != generations {
      t.Errorf("%s created %d hosts, want %d", label, hosts, generations)
    }
    for i, path := range paths {
      file := p.sourceFileByPath(path)
      if file == nil {
        t.Fatalf("%s dropped %s", label, path)
      }
      var want int32
      if i < count {
        want = 1
        if shimast.SourceFileInputText(file) != text {
          t.Errorf("%s stale text for %s", label, path)
        }
      }
      if got := disk.reads[file.FileName()].Swap(0); got != want {
        t.Errorf("%s read member %d %d times, want %d", label, i, got, want)
      }
    }
  }
  check("edit", "export const value = 1;", 1, 1, 0)
  check("equal", "export const value = 1;", 1, 0, 0)
  check("burst", "export const value = 2;", 65, 1, 1)
  check("next", "export const value = 3;", 1, 1, 0)
}

type batchProbeDisk struct {
  vfs.FS
  reads map[shimtspath.RootedFilePath]*atomic.Int32
  text  string
}

func (d *batchProbeDisk) ReadFile(name shimtspath.RootedFilePath) (string, bool) {
  if reads := d.reads[name]; reads != nil {
    reads.Add(1)
    return d.text, true
  }
  return d.FS.ReadFile(name)
}
