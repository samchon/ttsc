package main

import (
  "os"
  "path/filepath"
  "sync"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"

  "github.com/samchon/ttsc/packages/ttsc/internal/libraryfixture"
)

// TestServeLoadReadsNoParsedSourceAgain verifies a load leaves alone what the
// compiler has parsed (samchon/ttsc#3795).
//
// The graph used to read every source a second time to hash it, one after
// another, once the compiler was done.
//
//  1. Load a project and record each source the compiler's host returned.
//  2. Require that the witness read none of them after that.
//
// @evidence contracts/testing.md#behavioral-verification The real session loads a real project. The host and the witness's read operation report when they act, and both still do their work.
// @evidence contracts/testing.md#independent-expectations The sources are the two the test wrote. The issue states that a parsed file which did not move needs no other read.
// @evidence contracts/testing.md#distinguishing-cases Two sources, so that neither the first nor the last of a pass is an exception. A host that parsed neither fails the test.
// @evidence contracts/testing.md#execution-ownership Go unit test: one compiler session runs in this process over a temporary project.
func TestServeLoadReadsNoParsedSourceAgain(t *testing.T) {
  root := t.TempDir()
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{"compilerOptions":{"lib":["es5"],"skipLibCheck":true},"include":["src"]}`)
  writeGraphFile(t, filepath.Join(root, "src", "first.ts"), "export const first = 1;\n")
  writeGraphFile(t, filepath.Join(root, "src", "second.ts"), "export const second = 2;\n")

  var mutex sync.Mutex
  parsed := map[string]bool{}
  libraryfixture.Use(t, root, func(host shimcompiler.CompilerHost) shimcompiler.CompilerHost {
    return parsingHost{CompilerHost: libraryfixture.Share(host), report: func(name string) {
      mutex.Lock()
      defer mutex.Unlock()
      parsed[filepath.Base(name)] = true
    }}
  })
  disk := newDiskWitness(root)
  disk.read = func(path string) ([]byte, error) {
    mutex.Lock()
    defer mutex.Unlock()
    if parsed[filepath.Base(path)] {
      t.Errorf("%s was read again after it was parsed", filepath.Base(path))
    }
    return os.ReadFile(path)
  }
  disk.begin()
  session := &graphSession{cwd: root, tsconfig: "tsconfig.json", disk: disk}
  defer session.Close()
  if err := session.reload(); err != nil {
    t.Fatal(err)
  }
  for _, name := range []string{"first.ts", "second.ts"} {
    if !parsed[name] {
      t.Errorf("the compiler did not parse %s", name)
    }
  }
}

// parsingHost reports each file its host has parsed.
type parsingHost struct {
  shimcompiler.CompilerHost
  report func(string)
}

func (h parsingHost) GetSourceFile(options shimast.SourceFileParseOptions) *shimast.SourceFile {
  source := h.CompilerHost.GetSourceFile(options)
  h.report(string(options.FileName))
  return source
}
