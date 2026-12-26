package linthost

import (
  "path/filepath"
  "strings"
  "sync/atomic"
  "testing"
  "unsafe"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestChangedSourcesShareEqualText verifies that an equal save lends the
// existing source string to the edit host (samchon/ttsc#3205).
//
//  1. Load two modules with different text and give both the same new bytes.
//  2. Observe the equal reading through the host of the changed module.
//  3. Check the changed tree and count disk reads of both modules.
//
// @evidence contracts/testing.md#behavioral-verification The normal update builds a compiler host over the batch and parses the edited member.
// @evidence contracts/testing.md#independent-expectations A cloned string has different storage. The unchanged source supplies the expected address and the changed module must acquire its new text.
// @evidence contracts/testing.md#distinguishing-cases Keeping the clone duplicates storage. Keeping both old strings loses the edit. Reading again increases the counters.
// @evidence contracts/testing.md#execution-ownership The in-memory program owns the files and host callback. String addresses are compared without mutation.
func TestChangedSourcesShareEqualText(t *testing.T) {
  root := memoryProjectRoot(t)
  const text = "export const n = 1;"
  process := &lintProcess{}
  p, diagnostics, err := loadMemoryProgram(t, root, map[string]string{
    "tsconfig.json": `{"compilerOptions":{"types":[],"noLib":true},"files":["same.ts","edit.ts"]}`,
    "same.ts":       text,
    "edit.ts":       "export const n = 0;",
  }, loadProgramOptions{process: process, forceNoEmit: true})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %+v", err, diagnostics)
  }
  t.Cleanup(p.close)
  same, edit := filepath.Join(root, "same.ts"), filepath.Join(root, "edit.ts")
  first, second := p.sourceFileByPath(same), p.sourceFileByPath(edit)
  if first == nil || second == nil {
    t.Fatal("missing input")
  }
  original := shimast.SourceFileInputText(first)
  disk := &batchProbeDisk{FS: p.sourceDisk(), text: strings.Clone(text), reads: map[shimtspath.RootedFilePath]*atomic.Int32{
    first.FileName():  new(atomic.Int32),
    second.FileName(): new(atomic.Int32),
  }}
  if original != text || unsafe.StringData(original) == unsafe.StringData(disk.text) {
    t.Fatal("expected a distinct equal save")
  }
  p.sourceFS = disk
  var observed string
  process.wrapHost = func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
    observed, _ = host.FS().ReadFile(first.FileName())
    return host
  }
  updates, loads, ok := p.applyChangedSources([]string{same, edit}, nil)
  if !ok || updates != 2 || loads != 0 || observed != text {
    t.Fatalf("updates=%d loads=%d accepted=%v observed=%q", updates, loads, ok, observed)
  }
  if unsafe.StringData(observed) != unsafe.StringData(original) {
    t.Error("lint batch retained a duplicate source string")
  }
  if changed := p.sourceFileByPath(edit); changed == nil || shimast.SourceFileInputText(changed) != text {
    t.Error("lost the changed input")
  }
  for name, reads := range disk.reads {
    if n := reads.Load(); n != 1 {
      t.Errorf("%s read %d times", name, n)
    }
  }
}
