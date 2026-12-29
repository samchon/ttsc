package driver

import (
  "fmt"
  "slices"
  "testing"

  "github.com/microsoft/typescript-go/shim/bundled"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver/inputledger"
)

// readDisk counts the reads of each file.
type readDisk struct {
  *memoryFS
  reads map[shimtspath.RootedFilePath]int
}

func (d readDisk) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  d.reads[file]++
  return d.memoryFS.ReadFile(file)
}

// TestTransformGraphReadsEachManifestOnce verifies that the importers of one
// package share the text of its manifest while a graph replays them.
//
// Each importer resolves with a resolver of its own, below a filesystem that
// caches metadata only. The reads of a first graph were the product of the
// importers and the manifests (samchon/ttsc#2777).
//
//  1. Load five importers of one package and graph them: its manifest is read
//     once, and each importer still depends on it.
//  2. Change the manifest and graph again: it is read once more, and every
//     importer's resolution counts as moved.
//
// @evidence contracts/testing.md#behavioral-verification A real Program is graphed twice over a disk that counts reads.
// @evidence contracts/testing.md#independent-expectations One manifest needs one read, and a new version in it moves every resolution of the package.
// @evidence contracts/testing.md#distinguishing-cases The second graph tells a text shared within one graph from a text that outlives it.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a project in memory; it starts no process.
func TestTransformGraphReadsEachManifestOnce(t *testing.T) {
  t.Parallel()
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"module":"esnext","moduleResolution":"bundler","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
  write("node_modules/pkg/index.d.ts", "export declare const value: number;\n")
  manifest := shimtspath.RootedFilePath(write("node_modules/pkg/package.json", `{"name":"pkg","version":"1.0.0","types":"index.d.ts"}`))
  var importers []string
  for index := range 5 {
    name := fmt.Sprintf("src/importer%d.ts", index)
    write(name, "import { value } from \"pkg\";\nexport const copy = value;\n")
    importers = append(importers, name)
  }
  disk := readDisk{memoryFS: memoryDisk(root), reads: map[shimtspath.RootedFilePath]int{}}
  // One thread loads the Program, so the counts need no lock.
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: bundled.WrapFS(disk), SingleThreaded: true, LinkedPlugins: &[]PluginEntry{}})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()

  for _, step := range []struct {
    name, version string
    moved         bool
  }{{"the loaded manifest", "1.0.0", false}, {"a new version", "2.0.0", true}} {
    write("node_modules/pkg/package.json", `{"name":"pkg","version":"`+step.version+`","types":"index.d.ts"}`)
    clear(disk.reads)
    graph := NewTransformGraph(program, root)
    if reads := disk.reads[manifest]; reads != 1 {
      t.Errorf("%s was read %d times for %d importers", step.name, reads, len(importers))
    }
    for _, importer := range importers {
      if !slices.Contains(graph.Candidates[importer], "node_modules/pkg/package.json") {
        t.Errorf("%s: %s does not depend on the manifest: %v", step.name, importer, graph.Candidates[importer])
      }
      if moved := graph.InputProofFailures[importer] == string(inputledger.FailureResolutionChanged); moved != step.moved {
        t.Errorf("%s: %s moved=%t, want %t", step.name, importer, moved, step.moved)
      }
    }
  }
}
