package linthost

import (
  "fmt"
  "os"
  "path/filepath"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestResidentGraphReadsOnlyMovedReferences verifies the dependency graph reads
// references only for files an update changed, stores no edge for ambient
// modules, and misses no reference the compiler's own incremental engine
// reports (#2135, #2173).
//
// One changed import rebuilt the references of every file on one goroutine.
// Each file that declares an ambient module added one edge per Program file.
//
//  1. Load modules, ambient declarations, an augmentation, type and path
//     references and a project reference.
//  2. Compare the graph with the compiler's reference sets.
//  3. Edit a body, add an import, add a file and remove one, and count the
//     files whose references were read.
//
// @evidence contracts/testing.md#behavioral-verification The production graph follows real Program updates and reloads, and its own counter records each file it reads.
// @evidence contracts/testing.md#independent-expectations Upstream's incremental reference set is the oracle for completeness; each count is the number of files the step touched or whose import it moved.
// @evidence contracts/testing.md#distinguishing-cases In-place, import-changing, file-adding and file-removing updates and an unchanged reload take different paths, with twenty modules and twenty ambient declarations as the project size a count of at most two must not follow.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a temporary project whose Programs it closes; no native binary starts.
func TestResidentGraphReadsOnlyMovedReferences(t *testing.T) {
  root := realProjectPath(t.TempDir())
  write := func(name, text string) string {
    path := filepath.Join(root, filepath.FromSlash(name))
    writeFile(t, path, text)
    return path
  }
  write("tsconfig.json", `{"compilerOptions":{"skipDefaultLibCheck":true,"target":"ES2022","lib":["ES2022"],"module":"ESNext","moduleResolution":"Bundler","jsx":"react-jsx","types":["typed"],"noEmit":true},"include":["src"],"references":[{"path":"./referenced"}]}`)
  write("referenced/tsconfig.json", `{"compilerOptions":{"skipDefaultLibCheck":true,"composite":true,"target":"ES2022","lib":["ES2022"],"module":"ESNext","moduleResolution":"Bundler","types":[]},"files":["library.ts"]}`)
  write("referenced/library.ts", "export const library = 1;\n")
  write("node_modules/typed/index.d.ts", "declare const typed: number;\n")
  write("node_modules/@types/named/index.d.ts", "export const named: number;\n")
  write("node_modules/react/jsx-runtime.d.ts", "export namespace JSX { interface IntrinsicElements { a: {} } }\nexport const jsx: unknown;\n")
  for i := range 20 {
    write(fmt.Sprintf("src/ambient%d.d.ts", i), fmt.Sprintf("declare module \"ambient%d\" { const value: number; }\n", i))
  }
  for i := range 20 {
    write(fmt.Sprintf("src/module%d.ts", i), fmt.Sprintf("import { leaf } from \"./leaf\";\nexport const value%d = leaf;\n", i))
  }
  leaf := write("src/leaf.ts", "export const leaf = 1;\n")
  main := write("src/main.ts", "import { leaf } from \"./leaf\";\nimport { library } from \"../referenced/library\";\nimport { value } from \"ambient1\";\nimport { named } from \"named\";\nexport const main = [leaf, library, value, named];\n")
  write("src/view.tsx", "export const view = <a />;\n")
  write("src/augment.ts", "import \"./leaf\";\ndeclare module \"./leaf\" { interface Extra { value: number } }\n")
  write("src/directives.ts", "/// <reference types=\"named\" />\n/// <reference path=\"./path.d.ts\" />\nexport const directives = 1;\n")
  write("src/path.d.ts", "export const path: number;\n")

  files := shimcompiler.NewParsedFileCache()
  load := func() *program {
    t.Helper()
    prog, diagnostics, err := loadProgram(root, "tsconfig.json", loadProgramOptions{forceNoEmit: true, parsedFiles: files})
    if err != nil || len(diagnostics) != 0 || prog == nil {
      t.Fatalf("load: %v, diagnostics: %v", err, diagnostics)
    }
    return prog
  }
  prog := load()
  defer func() { prog.close() }()
  var graph residentProgramGraph
  reads := func(label string, want int) {
    t.Helper()
    before := graph.referenceReads.Load()
    graph.update(programGeneration{program: prog.tsProgram})
    if got := graph.referenceReads.Load() - before; got != int64(want) {
      t.Fatalf("%s: read the references of %d files, want %d", label, got, want)
    }
    assertGraphCoversUpstream(t, label, prog.tsProgram, &graph)
  }
  reads("load", len(userFiles(prog.tsProgram)))

  write("src/leaf.ts", "export const leaf = 2;\n")
  if !prog.applyChange(leaf) {
    t.Fatal("a body edit must replace the file in place")
  }
  reads("body edit", 1)
  write("src/main.ts", "import { leaf } from \"./leaf\";\nimport \"./module1\";\nexport const main = leaf;\n")
  if prog.applyChange(main) {
    t.Fatal("an import change must reconstruct the Program")
  }
  // directives.ts names a path, whose target does not depend on resolved names
  // alone, so it is read whenever the Program is reconstructed.
  reads("import change", 2)
  added := write("src/added.ts", "import \"./leaf\";\n")
  reload := func() {
    next := load()
    prog.close()
    prog = next
  }
  reload()
  reads("added file", 2)
  reload()
  reads("unchanged reload", 1)
  reads("same generation", 0)
  if err := os.Remove(added); err != nil {
    t.Fatal(err)
  }
  reload()
  reads("removed file", 1)
}

func userFiles(program *shimcompiler.Program) []*shimast.SourceFile {
  var files []*shimast.SourceFile
  for _, file := range program.SourceFiles() {
    if !isBundledSourceFile(file) {
      files = append(files, file)
    }
  }
  return files
}

// assertGraphCoversUpstream requires an edge for every reference upstream's
// incremental engine reports, except to a file with program-wide declarations,
// and no edge to a file that only declares ambient modules or from one that left.
func assertGraphCoversUpstream(t *testing.T, label string, program *shimcompiler.Program, graph *residentProgramGraph) {
  t.Helper()
  for _, file := range userFiles(program) {
    node := graph.nodes[shimast.SourceFilePathKey(file)]
    if node == nil || node.file != file {
      t.Fatalf("%s: no current node for %s", label, file.FileName())
    }
    for importer := range node.importers {
      if graph.nodes[importer.key] != importer {
        t.Fatalf("%s: %s keeps the importer %s that left", label, file.FileName(), importer.file.FileName())
      }
    }
    targets := make(map[*graphNode]struct{})
    for _, target := range node.targets {
      targets[target] = struct{}{}
      if _, linked := target.importers[node]; !linked {
        t.Fatalf("%s: %s is not recorded as an importer of %s", label, file.FileName(), target.file.FileName())
      }
      if filepath.Base(string(target.file.FileName())) == "ambient1.d.ts" {
        t.Fatalf("%s: %s has an edge to an ambient module", label, file.FileName())
      }
    }
    for _, reference := range shimcompiler.GetReferencedFilePaths(program, file) {
      target := graph.nodes[shimtspath.PathKey(reference)]
      if target == nil || target.global || target == node {
        continue
      }
      if _, stored := targets[target]; !stored {
        t.Fatalf("%s: %s misses its reference to %s", label, file.FileName(), target.file.FileName())
      }
    }
  }
}
