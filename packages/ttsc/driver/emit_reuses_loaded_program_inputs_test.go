package driver

import (
  "os"
  "path/filepath"
  "slices"
  "strings"
  "sync/atomic"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
  "github.com/microsoft/typescript-go/shim/vfs"
)

// emitInputReads counts actual content reads through the Program's FS port.
type emitInputReads struct {
  vfs.FS
  entry, dependency           string
  entryReads, dependencyReads atomic.Int64
}

func (fs *emitInputReads) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  switch filepath.Clean(string(file)) {
  case fs.entry:
    fs.entryReads.Add(1)
  case fs.dependency:
    fs.dependencyReads.Add(1)
  }
  return fs.FS.ReadFile(file)
}

// TestEmitReusesLoadedProgramInputs verifies checks and emitted-source
// provenance can consume one Program without reading its sources again.
//
// 1. Load a two-source native Program through its owned recording filesystem.
// 2. Check it, emit it and read provenance through that same Program.
// 3. Require exactly one callback per output and no additional source reads.
//
// @evidence contracts/testing.md#behavioral-verification Real LoadProgram, Diagnostics, EmitAll and NewEmitProvenanceRecorder use native inputs on one retained Program. The filesystem counts source reads at its explicit injected port. The writer counts actual callbacks by output.
// @evidence contracts/testing.md#independent-expectations Literal entry and dependency bytes define imported value and named CommonJS exports. A pair of authored JavaScript destinations and their sources establishes the provenance expectation separately from the captured map.
// @evidence contracts/testing.md#distinguishing-cases The source-read counter must observe both inputs during loading and stay fixed through checks, writes and provenance. Two sibling module names distinguish success in one file from the other.
// @evidence contracts/testing.md#execution-ownership This discoverable Go driver unit uses a supported scoped FS parameter and native in-process compiler. Writer callbacks stay in memory. It does not count internal compiler allocations or launch overhead.
func TestEmitReusesLoadedProgramInputs(t *testing.T) {
  root := t.TempDir()
  entry, dependency := filepath.Join(root, "entry.ts"), filepath.Join(root, "dependency.ts")
  for name, data := range map[string]string{
    "tsconfig.json": `{"compilerOptions":{"target":"es2020","module":"commonjs","types":[],"lib":["es5"],"skipDefaultLibCheck":true,"outDir":"dist"},"files":["entry.ts"]}`,
    "entry.ts":      `import { input } from "./dependency"; export const answer = input + 2;`,
    "dependency.ts": `export const input = 3;`,
  } {
    if err := os.WriteFile(filepath.Join(root, name), []byte(data), 0o600); err != nil {
      t.Fatal(err)
    }
  }
  observed := &emitInputReads{FS: DefaultFS(), entry: entry, dependency: dependency}
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: observed, TsgoArgs: []string{}, SingleThreaded: true})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load program: %v, %v", err, diagnostics)
  }
  t.Cleanup(func() {
    if err := program.Close(); err != nil {
      t.Error(err)
    }
  })
  entryReads, dependencyReads := observed.entryReads.Load(), observed.dependencyReads.Load()
  if entryReads == 0 || dependencyReads == 0 {
    t.Fatalf("real source observation missing: entry=%d, dependency=%d", entryReads, dependencyReads)
  }
  loaded := program.TSProgram
  if diagnostics = program.Diagnostics(); len(diagnostics) != 0 {
    t.Fatalf("unexpected diagnostics: %v", diagnostics)
  }
  writes := map[string][]string{}
  writer, provenance, err := program.NewEmitProvenanceRecorder(func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    path := filepath.Clean(string(file))
    writes[path] = append(writes[path], text)
    return nil
  })
  if err != nil {
    t.Fatal(err)
  }
  if _, diagnostics, err = program.EmitAll(NewRewriteSet(), writer); err != nil || len(diagnostics) != 0 {
    t.Fatalf("emit: %v, %v", err, diagnostics)
  }
  owners := provenance()
  if len(writes) != 2 || len(owners) != 2 {
    t.Fatalf("want two output callbacks and owners, got %d and %d", len(writes), len(owners))
  }
  for _, output := range []struct{ file, source, text string }{
    {"entry.js", entry, "exports.answer = dependency_1.input + 2"},
    {"dependency.js", dependency, "exports.input = 3"},
  } {
    destination := filepath.Join(root, "dist", output.file)
    emitted := writes[destination]
    if len(emitted) != 1 || !strings.Contains(emitted[0], output.text) {
      t.Errorf("unexpected callbacks for %s: %v", output.file, emitted)
    }
    physical, err := filepath.EvalSymlinks(output.source)
    if err != nil {
      t.Fatal(err)
    }
    if !slices.Equal(owners[destination], []string{physical}) {
      t.Errorf("provenance of %s = %v, want %s", output.file, owners[destination], physical)
    }
  }
  if program.TSProgram != loaded || observed.entryReads.Load() != entryReads || observed.dependencyReads.Load() != dependencyReads {
    t.Errorf("consumers did not reuse loaded inputs: entry=%d/%d, dependency=%d/%d", observed.entryReads.Load(), entryReads, observed.dependencyReads.Load(), dependencyReads)
  }
}
