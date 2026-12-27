package compiler_test

import (
  "context"
  "fmt"
  "runtime"
  "slices"
  "strings"
  "testing"
  "unsafe"
  "weak"

  "github.com/microsoft/TypeScript/tsc/internal/execute/tsc"
  "github.com/microsoft/TypeScript/tsc/internal/tspath"
  "github.com/microsoft/TypeScript/tsc/internal/vfs"
  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
  "github.com/microsoft/TypeScript/tsc/shim/compiler/command"
)

// TestResidentCompilationReleasesRequestData verifies that a held Program
// lets go of the command and its private comparison data between edits (#3263).
//
//  1. Break a reader by changing the type of an export. Compare the report
//     with tsc and require the command to transfer its output without a copy.
//  2. Keep the Program and report alive. Collect the command and check what
//     the compiler kept after counting the two affected sources.
//  3. Ask a separate diagnostic client for both paths and the changed
//     declaration, then rest and repair the project.
//
// @evidence contracts/testing.md#behavioral-verification The real command runs over the resident fixture. A weak pointer follows the private options that only that command holds.
// @evidence contracts/testing.md#independent-expectations The authored import needs a number. Its reader and provider require checking, and only the provider's declaration changes.
// @evidence contracts/testing.md#distinguishing-cases The compiler returns a count while a public diagnostic query also returns the paths. Keeping the response alive distinguishes its bytes from the command.
// @evidence contracts/testing.md#execution-ownership The Go unit supplies a private disk and observes the command in memory without an external process.
func TestResidentCompilationReleasesRequestData(t *testing.T) {
  project := openResidentProject(t, []string{"--noEmit"}, `"strict":true`)
  var request weak.Pointer[ResidentCompilationOptions]
  var writer fmt.Stringer
  project.options.Start = func(options *ResidentCompilationOptions, disk vfs.FS) ResidentProcess {
    private := *options
    request = weak.Make(&private)
    process := command.Start(&private, disk)
    writer = process.(tsc.System).Writer().(fmt.Stringer)
    return process
  }
  project.host = NewResidentCompilation(project.options)
  project.compile("first", ResidentChange{})
  ctx := context.Background()
  var client ResidentDiagnostics
  base := project.program()
  client.Diagnostics(ctx, base)
  source := project.edit("src/value.ts", 2)
  change := ResidentChange{Complete: true, Paths: []string{source}}
  result := project.compile("changed declaration", change)
  if result.Checked != 2 || !strings.Contains(result.Output, "TS2322") {
    t.Fatalf("unexpected response: %+v", result)
  }
  if unsafe.StringData(writer.String()) != unsafe.StringData(result.Output) {
    t.Error("the command copied its report")
  }
  writer = nil
  runtime.GC()
  if request.Value() != nil {
    t.Error("held Program retained the command process")
  }
  checked, moved := RetainedCompilationPaths(project.host)
  if checked != 0 {
    t.Errorf("retained private checked paths: %d slots", checked)
  }
  if moved != 0 {
    t.Errorf("retained private moved declarations: %d keys", moved)
  }
  client.Diagnostics(ctx, project.program())
  keys, known := client.MovedDeclarations(weak.Make(base))
  _, changed := keys[tspath.PathKey(source)]
  paths := client.CheckedPaths()
  if !known || !changed || len(keys) != 1 || len(paths) != 2 || !slices.Contains(paths, tspath.PathKey(source)) || !slices.Contains(paths, "/project/src/reader.ts") {
    t.Errorf("public query: moved=%v known=%v checked=%v", keys, known, paths)
  }
  project.host.Rest()
  project.edit("src/value.ts", 0)
  if fixed := project.compile("repaired", change); fixed.Status != 0 || fixed.Checked != 2 {
    t.Errorf("repair: %+v", fixed)
  }
  runtime.KeepAlive(result.Output)
}
