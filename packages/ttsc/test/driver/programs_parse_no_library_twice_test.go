package driver_test

import (
  "os"
  "path/filepath"
  "sync/atomic"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  "github.com/microsoft/typescript-go/shim/bundled"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/compilerhost"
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
//  3. Let a test parse for itself, and require the libraries to be parsed again
//     and the sharing to return after it.
//
// @evidence contracts/testing.md#behavioral-verification Two counting hosts, one above and one below the shared libraries, observe real driver loads through the seam every host passes.
// @evidence contracts/testing.md#independent-expectations The compiler carries the text of its libraries, so one parse serves the process. A project's source is parsed once by each Program that reads it.
// @evidence contracts/testing.md#distinguishing-cases A library against an authored source, a sharing against a self-parsing test, and the state after the latter.
// @evidence contracts/testing.md#execution-ownership An in-process Go test that runs alone, because it counts what the process parses, and that puts the shared libraries back. Its project is a temporary directory.
func TestProgramsParseNoLibraryTwice(t *testing.T) {
  runAlone(t)
  t.Cleanup(func() { libraryfixture.Use(libraryfixture.Share) })
  root := t.TempDir()
  source := filepath.Join(root, "main.ts")
  write := func(file, text string) {
    t.Helper()
    if err := os.WriteFile(file, []byte(text), 0o600); err != nil {
      t.Fatal(err)
    }
  }
  write(filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"noEmit":true},"files":["main.ts"]}`)
  load := func(t *testing.T, text string) *shimast.SourceFile {
    t.Helper()
    write(source, text)
    program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{LinkedPlugins: &[]driver.PluginEntry{}})
    if err != nil || program == nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %v", err, diagnostics)
    }
    defer program.Close()
    if findings := program.Diagnostics(); len(findings) != 0 {
      t.Fatalf("check: %v", findings)
    }
    file := program.SourceFile(source)
    if file == nil || file.Text() != text {
      t.Fatalf("the Program lost its own source: %v", file)
    }
    return file
  }
  first := load(t, "export const value: number = 1;\n")

  var asked, parsed, sources atomic.Int64
  count := func(share func(shimcompiler.CompilerHost) shimcompiler.CompilerHost) {
    asked.Store(0)
    parsed.Store(0)
    sources.Store(0)
    libraryfixture.Use(func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
      return countingHost{share(countingHost{host, &parsed, &sources}), &asked, new(atomic.Int64)}
    })
  }
  // countPresent counts around what the seam does now.
  countPresent := func() {
    present := compilerhost.Wrap
    count(func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
      if present == nil {
        return host
      }
      return present(host).(shimcompiler.CompilerHost)
    })
  }
  count(libraryfixture.Share)
  if load(t, "export const value: number = 1;\n") == first {
    t.Error("two Programs shared a project's source")
  }
  load(t, "export const other: string = \"other\";\n")
  if asked.Load() == 0 || parsed.Load() != 0 || sources.Load() != 2 {
    t.Errorf("two loads asked for %d libraries, parsed %d and parsed %d sources; want some, 0 and 2", asked.Load(), parsed.Load(), sources.Load())
  }
  libraryfixture.Use(libraryfixture.Share)

  t.Run("a test that parses for itself", func(t *testing.T) {
    libraryfixture.ParseOwn(t)
    countPresent()
    load(t, "export const own = 1;\n")
    if asked.Load() == 0 || parsed.Load() != asked.Load() {
      t.Errorf("the test asked for %d libraries and parsed %d", asked.Load(), parsed.Load())
    }
  })
  countPresent()
  load(t, "export const after = 1;\n")
  if parsed.Load() != 0 {
    t.Errorf("after that test %d libraries were parsed again", parsed.Load())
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
