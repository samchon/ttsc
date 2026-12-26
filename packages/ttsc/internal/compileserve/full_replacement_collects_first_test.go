package compileserve

import (
  "encoding/json"
  "fmt"
  "io"
  "runtime"
  "testing"

  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestFullReplacementCollectsFirst verifies the resident compiler collects a
// spent generation before it loads the next, or right after comparing the two
// when results survive, so a burst does not hold two at once (#3063, #3440).
//
//  1. Load 34 modules and their library, then replace every module body twice.
//  2. Count forced collections when the replacement reads the library again.
//  3. Repeat with one equal body, with a single edit and without any edit.
//
// @evidence contracts/testing.md#behavioral-verification The request handler compiles in-memory sources. The runtime's own counter of forced collections is read inside the replacement load and after the answer.
// @evidence contracts/testing.md#independent-expectations One spent generation needs one collection. One that still supplies results is garbage only after the load. An update in place retires nothing, so collecting would only delay the answer.
// @evidence contracts/testing.md#distinguishing-cases A surviving body in a reload moves the collection behind the load. An edit in place and an equal repeat have none. The second full replacement follows an answer without rest between them.
// @evidence contracts/testing.md#execution-ownership A Go unit owns one state and a private memory filesystem. No process, timer or watch loop starts.
func TestFullReplacementCollectsFirst(t *testing.T) {
  const config = "/project/tsconfig.json"
  const library = "/project/library.d.ts"
  disk := &collectionDisk{listingDisk: &listingDisk{files: map[string]string{
    library: `interface Array<T> {} interface Boolean {} interface Function {}
interface CallableFunction {} interface NewableFunction {} interface IArguments {}
interface Number {} interface Object {} interface RegExp {} interface String {}`,
  }}}
  names := []string{library}
  for i := range 34 {
    path := fmt.Sprintf("/project/m%d.ts", i)
    disk.files[path] = "export const n = 0;\n"
    names = append(names, path)
  }
  encode := func(value any) string {
    t.Helper()
    data, err := json.Marshal(value)
    if err != nil {
      t.Fatal(err)
    }
    return string(data)
  }
  disk.files[config] = `{"compilerOptions":{"types":[],"noLib":true,"skipLibCheck":true,"module":"esnext","moduleResolution":"bundler"},"files":` + encode(names) + "}"
  held := state{options: shimcompiler.ResidentCompilationOptions{
    Args:             []string{"-p", config, "--noEmit"},
    CurrentDirectory: "/project",
    LibraryDirectory: "/project",
    FS:               disk,
    Start:            command.Start,
  }}
  forced := func() uint32 {
    var stats runtime.MemStats
    runtime.ReadMemStats(&stats)
    return stats.NumForcedGC
  }
  modules := names[1:]
  for _, step := range []struct {
    name     string
    edited   []string
    reported []string
    parsed   int
    loads    bool
    // early and late count the collections before and after the library read.
    early, late uint32
  }{
    {name: "first load", edited: modules, reported: modules, parsed: 35, loads: true},
    {name: "every body", edited: modules, reported: modules, parsed: 34, loads: true, early: 1},
    {name: "every body again", edited: modules, reported: modules, parsed: 34, loads: true, early: 1},
    {name: "one equal body", edited: modules[1:], reported: modules, parsed: 33, loads: true, late: 1},
    {name: "one body", edited: modules[:1], reported: modules[:1], parsed: 1},
    {name: "no edit"},
  } {
    for _, path := range step.edited {
      disk.files[path] = fmt.Sprintf("export const n = %q;\n", step.name)
    }
    before := forced()
    var during uint32
    disk.onLibrary = func() { during = forced() - before }
    result := held.handle(`{"complete":true,"changed":`+encode(step.reported)+"}", io.Discard)
    disk.onLibrary = nil
    after := forced() - before
    if result.Declined || result.Status != 0 || result.Telemetry.ParsedFiles != step.parsed || result.Telemetry.Reused == step.loads {
      t.Fatalf("%s: unexpected answer: %+v", step.name, result)
    }
    want := step.early + step.late
    if after != want {
      t.Errorf("%s: %d forced collections, want %d", step.name, after, want)
    }
    if step.early != 0 && during != step.early {
      t.Errorf("%s: loaded the replacement beside the spent generation", step.name)
    }
    if step.late != 0 && during != 0 {
      t.Errorf("%s: collected before the comparison", step.name)
    }
  }
}

// collectionDisk observes the read of the library, which every load makes
// after the compiler decided what to do with the former generation.
type collectionDisk struct {
  *listingDisk
  onLibrary func()
}

func (d *collectionDisk) ReadFile(file shimtspath.RootedFilePath) (string, bool) {
  if d.onLibrary != nil && file.AsString() == "/project/library.d.ts" {
    d.onLibrary()
  }
  return d.listingDisk.ReadFile(file)
}
