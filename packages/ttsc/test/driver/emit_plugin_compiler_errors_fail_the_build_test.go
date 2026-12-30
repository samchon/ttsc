package driver_test

import (
  "errors"
  "path/filepath"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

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
