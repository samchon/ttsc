package driver

import (
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"
)

// TestPooledChecksAndEmitsReportAlike verifies a one-shot check that also
// writes build information.
//
// Such a load spreads its files over several checkers. A missing global type
// ends the compiler's report before its semantic stage. The emit that follows
// has to ask every checker of the pool whether that happened, since its own
// checker saw one part of the files alone.
//
//  1. Load a noEmit project with build information in a batch, once clean and
//     once with a type error.
//  2. Report it, then emit, and require the same findings from both and the
//     build information as the only output.
//  3. Walk the sources and stop at the first.
//
// @evidence contracts/testing.md#behavioral-verification A pooled Program reports and emits; findings and writes are read.
// @evidence contracts/testing.md#independent-expectations The authored assignment is one TS2322, and noEmit leaves only the build information.
// @evidence contracts/testing.md#distinguishing-cases The two projects differ in one type error, in the file that the first checker need not own.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over projects in memory. It sets the batch marker for its own duration.
func TestPooledChecksAndEmitsReportAlike(t *testing.T) {
  t.Setenv(shimcompiler.BatchEnv, "1")
  for text, want := range map[string][]int32{
    "export const second: number = 2;\n":     nil,
    "export const second: number = \"2\";\n": {2322},
  } {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"strict":true,"noEmit":true,"incremental":true,"tsBuildInfoFile":"state.tsbuildinfo","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"include":["src"]}`)
    write("src/first.ts", "export const first = 1;\n")
    write("src/second.ts", text)
    program, diagnostics, err := loadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), LinkedPlugins: &[]PluginEntry{}}, nil, func() func() { return nil })
    if err != nil || program == nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %v", diagnostics, err)
    }
    if !program.pooled {
      t.Fatal("the batch check was not pooled")
    }
    codes := func(found []Diagnostic) []int32 {
      var out []int32
      for _, diagnostic := range found {
        out = append(out, diagnostic.Code)
      }
      return out
    }
    if got := codes(program.Diagnostics()); !slices.Equal(got, want) {
      t.Errorf("%q: the check reports %v, want %v", text, got, want)
    }
    var written []string
    _, found, _, err := program.EmitIncremental(nil, func(file shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
      written = append(written, string(file))
      return nil
    })
    if got := codes(found); err != nil || !slices.Equal(got, want) {
      t.Errorf("%q: the emit reports %v, %v, want %v", text, got, err, want)
    }
    if state := []string{root + "/state.tsbuildinfo"}; !slices.Equal(written, state) {
      t.Errorf("%q: the emit wrote %q, want %q", text, written, state)
    }

    visited := 0
    program.eachSourceFile(func(*shimast.SourceFile) bool {
      visited++
      return false
    })
    if visited != 1 {
      t.Errorf("a walk that stops visited %d sources", visited)
    }
    if err := program.Close(); err != nil {
      t.Fatal(err)
    }
  }
}
