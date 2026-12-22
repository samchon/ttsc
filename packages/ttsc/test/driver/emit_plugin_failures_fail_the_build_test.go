package driver_test

import (
  "errors"
  "fmt"
  "os"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// keptSource is a transform that changes nothing. It moves an emit from the
// compiler's own lane to the one the driver assembles.
func keptSource(_ *shimprinter.EmitContext, file *shimast.SourceFile) *shimast.SourceFile {
  return file
}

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

// TestEmitPluginCompilerErrorsFailTheBuild verifies that an error the compiler
// finds before, during or after the transforms ends a plugin emit with a Go
// error, and that noEmitOnError then writes nothing.
//
// Hosts in the wild check the error and only print the diagnostics. The
// JavaScript is assembled before the declarations, and a plugin may ask the
// checker itself after the gate, so an error can arise with output on its way.
//
//  1. Emit a type error, a class that has no declaration, and a transform whose
//     own query finds an unresolved name.
//  2. Require one finding with its code, a failure naming its phase, and output
//     only where noEmitOnError is off.
//  3. Require no invented position for the generated code.
//
// @evidence contracts/testing.md#behavioral-verification EmitWithPluginTransformers meets real findings of the compiler; the error, its diagnostics and every write are read.
// @evidence contracts/testing.md#independent-expectations The authored sources and the generated identifier are TS2322, TS4094 and TS2304 by themselves.
// @evidence contracts/testing.md#distinguishing-cases The error arises before the emit, in the declarations with and without noEmitOnError, and after a first clean file with and without a declaration pass.
// @evidence contracts/testing.md#execution-ownership The driver unit loads each Program over a temporary project in this process, captures its writes and closes it.
func TestEmitPluginCompilerErrorsFailTheBuild(t *testing.T) {
  const clean = "export const first = 1;\n"
  const undeclarable = "export const value = class { private hidden = 1; };\n"
  for _, row := range []struct {
    name    string
    options string
    source  string
    // asks lets the transform of the second file query a generated name.
    asks   bool
    code   int32
    writes bool
    text   []string
  }{
    {
      name: "a type error", options: `"noEmitOnError":true`, source: "export const value: number = \"bad\";\n", code: 2322,
      text: []string{"native plugin pre-emit checking failed", "build output is incomplete", "error", "TS2322", "index.ts"},
    },
    {
      name: "no declaration", options: `"noEmitOnError":true,"declaration":true`, source: undeclarable, code: 4094,
      text: []string{"declaration output is incomplete or skipped", "TS4094"},
    },
    {
      name: "no declaration, emitted", options: `"declaration":true`, source: undeclarable, code: 4094, writes: true,
      text: []string{"declaration output is incomplete or skipped", "TS4094"},
    },
    {
      name: "a late query", options: `"noEmitOnError":true`, source: clean, asks: true, code: 2304,
      text: []string{"error TS2304", "generated code", "no authored source location", "native plugin"},
    },
    {
      name: "a late query before declarations", options: `"noEmitOnError":true,"declaration":true`, source: clean, asks: true, code: 2304,
      text: []string{"error TS2304", "generated code", "no authored source location", "native plugin"},
    },
  } {
    root := t.TempDir()
    writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"target":"es2020","module":"commonjs","outDir":"lib","sourceMap":true,`+row.options+`},"files":["first.ts","index.ts"]}`)
    writeProjectFile(t, root, "first.ts", clean)
    writeProjectFile(t, root, "index.ts", row.source)
    program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("%s: load: %v %v", row.name, err, diagnostics)
    }
    t.Cleanup(func() { _ = program.Close() })
    outputs := map[string]string{}
    diagnostics, err = program.EmitWithPluginTransformer(func(_ *shimprinter.EmitContext, file *shimast.SourceFile) *shimast.SourceFile {
      if row.asks && filepath.Base(string(file.FileName())) == "index.ts" {
        f := shimast.NewNodeFactory(shimast.NodeFactoryHooks{})
        member := f.NewPropertyAccessExpression(f.NewIdentifier("generatedInput"), nil, f.NewIdentifier("value"), shimast.NodeFlagsNone)
        member.Parent = file.AsNode()
        shimast.SetParentInChildrenUnset(member)
        program.Checker.GetConstantValue(member)
      }
      return file
    }, func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
      outputs[filepath.Base(string(file))] = text
      return nil
    })
    var failure *driver.PluginEmitError
    if !errors.As(err, &failure) || len(diagnostics) != 1 || diagnostics[0].Code != row.code {
      t.Errorf("%s: answered %v with %v", row.name, err, diagnostics)
      continue
    }
    for _, text := range row.text {
      if !strings.Contains(err.Error(), text) {
        t.Errorf("%s: %q is missing: %v", row.name, text, err)
      }
    }
    if found := diagnostics[0]; row.asks && (found.Line != 0 || found.Column != 0 || found.Start != nil || found.Length != nil) {
      t.Errorf("%s: invented a position: %+v", row.name, found)
    }
    if (len(outputs) != 0) != row.writes {
      t.Errorf("%s: wrote %v", row.name, outputs)
    }
    if js := outputs["index.js"]; row.writes && (!strings.Contains(js, "this.hidden = 1;") || !strings.Contains(js, "exports.value = value;")) {
      t.Errorf("%s: the JavaScript is not the authored class: %q", row.name, js)
    }
  }
}
