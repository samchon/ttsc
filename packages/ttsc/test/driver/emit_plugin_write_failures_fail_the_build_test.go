package driver_test

import (
  "errors"
  "fmt"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitPluginWriteFailuresFailTheBuild verifies that a plugin emit which
// cannot write an artifact never reports success, and that the default writer
// creates the output directory.
//
// JavaScript is written by the driver, declarations by the compiler, which turns
// an error of the writer into a diagnostic, and noEmitOnError holds all of it
// back until the end. Each of these ways has its own place to lose the error.
//
//  1. Load a project with JavaScript, declarations and both maps, with and
//     without noEmitOnError.
//  2. Emit it with and without a transform, failing each artifact in turn.
//  3. Emit with the default writer against a file in place of the output
//     directory, then without it.
//
// @evidence contracts/testing.md#behavioral-verification EmitWithPluginTransformers meets a failing callback and a real obstruction on disk; the returned error and the written files are read.
// @evidence contracts/testing.md#independent-expectations The injected error text has to come back, a file cannot hold a directory entry, and the options name four artifacts.
// @evidence contracts/testing.md#distinguishing-cases Four artifacts, the held and the immediate write, and the lanes with and without a transform fail apart; the same Program then emits everything.
// @evidence contracts/testing.md#execution-ownership The driver unit loads two Programs over temporary projects in this process and closes them.
func TestEmitPluginWriteFailuresFailTheBuild(t *testing.T) {
  artifacts := []string{"index.js", "index.js.map", "index.d.ts", "index.d.ts.map"}
  for _, held := range []bool{false, true} {
    root := t.TempDir()
    writeProjectFile(t, root, "tsconfig.json", fmt.Sprintf(`{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"target":"es2020","module":"commonjs","outDir":"lib","declaration":true,"sourceMap":true,"declarationMap":true,"noEmitOnError":%v},"files":["index.ts"]}`, held))
    writeProjectFile(t, root, "index.ts", "export const value: number = 1;\n")
    program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("load: %v %v", err, diagnostics)
    }
    t.Cleanup(func() { _ = program.Close() })
    lib := filepath.Join(root, "lib")
    for _, transforms := range [][]driver.PluginTransform{nil, {keptSource}} {
      name := fmt.Sprintf("noEmitOnError=%v, %d transforms", held, len(transforms))
      for _, artifact := range artifacts {
        failed := false
        _, err := program.EmitWithPluginTransformers(transforms, func(file shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
          if filepath.Base(string(file)) == artifact {
            failed = true
            return errors.New("output device unavailable")
          }
          return nil
        })
        if !failed || err == nil || !strings.Contains(err.Error(), "output device unavailable") {
          t.Errorf("%s: %s: failed=%v, the emit answered %v", name, artifact, failed, err)
        }
      }

      if err := os.WriteFile(lib, []byte("occupied"), 0o644); err != nil {
        t.Fatal(err)
      }
      if _, err := program.EmitWithPluginTransformers(transforms, nil); err == nil {
        t.Errorf("%s: an occupied output directory was a success", name)
      }
      if err := os.Remove(lib); err != nil {
        t.Fatal(err)
      }
      if diagnostics, err := program.EmitWithPluginTransformers(transforms, nil); err != nil || len(diagnostics) != 0 {
        t.Errorf("%s: emit: %v %v", name, err, diagnostics)
      }
      for _, artifact := range artifacts {
        if text, err := os.ReadFile(filepath.Join(lib, artifact)); err != nil || len(text) == 0 {
          t.Errorf("%s: %s: %d bytes, %v", name, artifact, len(text), err)
        }
      }
      if err := os.RemoveAll(lib); err != nil {
        t.Fatal(err)
      }
    }
  }
}
