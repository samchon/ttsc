package driver_test

import (
  "path/filepath"
  "sync/atomic"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

// TestProgramsParseNoLibraryTwice verifies the many small Programs of a test
// process share the work that does not depend on their few lines.
//
// Each driver case loads Programs of its own. Parsing and binding the default
// libraries for each of them cost far more than the case.
//
//  1. Load a project, then count what a second load and a one-shot load of
//     another text ask for and what they parse.
//  2. Require no library to be parsed again, and each Program to hold its own
//     source with its own text.
//  3. Let a test parse for itself, and require a library of its own in its
//     folder alone, while the test runs and after it.
//
// @evidence contracts/testing.md#behavioral-verification Two counting hosts, one above and one below the shared libraries, observe real driver loads through the seam every host passes. The trees of the loaded Programs show which of them share a library.
// @evidence contracts/testing.md#independent-expectations The compiler carries the text of its libraries, so one parse serves the process. A project's source is parsed once by each Program that reads it.
// @evidence contracts/testing.md#distinguishing-cases A library against an authored source, a sharing against a self-parsing folder, a folder beside the latter, and the state after the latter.
// @evidence contracts/testing.md#execution-ownership An in-process Go test beside others. Its projects are temporary directories, and it counts only their Programs.
func TestProgramsParseNoLibraryTwice(t *testing.T) {
  load := func(t *testing.T, root, text string) (source, library *shimast.SourceFile) {
    t.Helper()
    writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"noEmit":true},"files":["main.ts"]}`)
    writeProjectFile(t, root, "main.ts", text)
    program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{LinkedPlugins: &[]driver.PluginEntry{}})
    if err != nil || program == nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %v", err, diagnostics)
    }
    defer program.Close()
    if findings := program.Diagnostics(); len(findings) != 0 {
      t.Fatalf("check: %v", findings)
    }
    file := program.SourceFile(filepath.Join(root, "main.ts"))
    if file == nil || file.Text() != text {
      t.Fatalf("the Program lost its own source: %v", file)
    }
    return file, libraryFile(t, program)
  }
  root := t.TempDir()
  first, shared := load(t, root, "export const value: number = 1;\n")

  var asked, parsed, sources atomic.Int64
  libraryfixture.Use(t, root, func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
    return countingHost{libraryfixture.Share(countingHost{host, &parsed, &sources}), &asked, new(atomic.Int64)}
  })
  if again, _ := load(t, root, "export const value: number = 1;\n"); again == first {
    t.Error("two Programs shared a project's source")
  }
  load(t, root, "export const other: string = \"other\";\n")
  if asked.Load() == 0 || parsed.Load() != 0 || sources.Load() != 2 {
    t.Errorf("two loads asked for %d libraries, parsed %d and parsed %d sources; want some, 0 and 2", asked.Load(), parsed.Load(), sources.Load())
  }

  own := t.TempDir()
  t.Run("a test that parses for itself", func(t *testing.T) {
    libraryfixture.ParseOwn(t, own)
    if _, library := load(t, filepath.Join(own, "below"), "export const own = 1;\n"); library == shared {
      t.Error("the folder that parses for itself took the shared library")
    }
    if _, library := load(t, own+"-beside", "export const beside = 1;\n"); library != shared {
      t.Error("a folder with a longer name parsed a library of its own")
    }
  })
  if _, library := load(t, own, "export const after = 1;\n"); library != shared {
    t.Error("after that test a library was parsed again")
  }
}

// countingHost counts the files asked of the host it wraps.
type countingHost struct {
  shimcompiler.CompilerHost
  libraries *atomic.Int64
  sources   *atomic.Int64
}

func (h countingHost) GetSourceFile(options shimast.SourceFileParseOptions) *shimast.SourceFile {
  if bundled.IsBundled(string(options.FileName)) {
    h.libraries.Add(1)
  } else {
    h.sources.Add(1)
  }
  return h.CompilerHost.GetSourceFile(options)
}
