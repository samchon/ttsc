package compiler_test

import (
  "fmt"
  "testing"

  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationChecksWhatABatchLeftUnread verifies the files that a
// private check lends to the next Program although no report named them.
//
// A batch that replaces every checked source gives the held Program up. The
// files nobody checks are lent from it, so a text or a module kind that moved
// without a report has to be found while they are lent.
//
//  1. Check 33 sources beside a library, an ambient file and an unchecked one.
//  2. Edit every source. Without a report, change the ambient text and make the
//     package a module.
//  3. Require the new ambient text, the unchecked file parsed as a module, and
//     the very same library.
//
// @evidence contracts/testing.md#behavioral-verification The resident compile loads a batch over the files it held, and the files of the next Program are read.
// @evidence contracts/testing.md#independent-expectations The disk states each text, and a source of a module package is a module. A new tsc over the same disk gives the report.
// @evidence contracts/testing.md#distinguishing-cases One lent file moved its text, one its module kind, and one nothing.
// @evidence contracts/testing.md#execution-ownership Go unit over the resident fixture's disk in memory; it starts no process.
func TestResidentCompilationChecksWhatABatchLeftUnread(t *testing.T) {
  const library, ambient, unchecked = "/project/src/library.d.ts", "/project/src/ambient.d.ts", "/project/src/unchecked.ts"
  p := newResidentProject(t, []string{"--noEmit", "--module", "node16", "--moduleResolution", "node16"})
  p.configure(`"strict":true,"skipLibCheck":true,"declaration":false,"moduleDetection":"auto"`)
  p.disk.write("/project/package.json", "{}")
  p.disk.write(ambient, "declare const ambient: 1;\n")
  p.disk.write(unchecked, "// @ts-nocheck\nvar unchecked = 1;\n")
  var paths []string
  for i := range 33 {
    path := fmt.Sprintf("/project/src/m%d.ts", i)
    p.disk.write(path, "export const m = 1;\n")
    paths = append(paths, path)
  }
  if first := p.compile("first", ResidentChange{}); first.Status != 0 {
    t.Fatalf("unexpected errors: %q", first.Output)
  }
  file := func(name tspath.RootedFilePath) (text string, module bool) {
    source := p.program().GetSourceFile(name)
    if source == nil {
      t.Fatalf("%s left the Program", name)
    }
    return source.Text(), source.ParseOptions().ExternalModuleIndicatorOptions.Force
  }
  if _, module := file(unchecked); module {
    t.Fatal("a source of a CommonJS package is a module")
  }
  held := p.program().GetSourceFile(library)
  for _, path := range paths {
    p.disk.write(path, "export const m = 2;\n")
  }
  p.disk.write(ambient, "declare const ambient: 2;\n")
  p.disk.write("/project/package.json", `{"type":"module"}`)
  if batch := p.compile("batch", ResidentChange{Complete: true, Paths: paths}); !batch.Loaded || batch.Status != 0 {
    t.Fatalf("batch: %+v", batch)
  }
  if text, _ := file(ambient); text != "declare const ambient: 2;\n" {
    t.Errorf("kept the former ambient text %q", text)
  }
  if _, module := file(unchecked); !module {
    t.Error("kept the parse of a script")
  }
  if p.program().GetSourceFile(library) != held {
    t.Error("parsed an unchanged library again")
  }
}
