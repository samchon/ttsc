package driver_test

import (
  "path/filepath"
  "reflect"
  "slices"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitConfinesOutputsToTheConfiguredDirectories verifies that no emit writes
// beside the sources of a dependency.
//
// A project inside a package resolves that package by its own name, without a
// node_modules folder on the way. The compiler then emits the TypeScript of the
// package too, and computes places outside the project for it. Each whole-program
// operation decides over its outputs itself.
//
//  1. Load a project nested in the package it imports, with separate folders for
//     scripts and declarations.
//  2. Emit through every whole-program operation.
//  3. Require exactly the four outputs of the project's own source, and no plugin
//     work on a source without one.
//
// @evidence contracts/testing.md#behavioral-verification EmitAllRaw, EmitAll, EmitWithPluginTransformers and EmitIncremental run over one Program, and every callback is recorded.
// @evidence contracts/testing.md#independent-expectations The four paths are authored from the configured folders and the one source of the project.
// @evidence contracts/testing.md#distinguishing-cases Declarations lie outside outDir and must stay, while both outputs of the package lie outside each folder and must not come.
// @evidence contracts/testing.md#execution-ownership An in-process Go unit over a temporary project; nothing is written and no process starts.
func TestEmitConfinesOutputsToTheConfiguredDirectories(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "package.json", `{ "name": "dep", "version": "1.0.0", "exports": { ".": "./src/index.ts" } }`)
  writeProjectFile(t, root, "src/index.ts", "export * from \"./extra\";\nexport const dep: number = 1;\n")
  writeProjectFile(t, root, "src/extra.ts", "export const extra: string = \"x\";\n")
  writeProjectFile(t, root, "proj/tsconfig.json", `{
  "compilerOptions": {
    "lib": ["es5"],
    "module": "commonjs",
    "moduleResolution": "bundler",
    "rootDir": "src",
    "outDir": "dist",
    "sourceMap": true,
    "declaration": true,
    "declarationMap": true,
    "declarationDir": "types",
    "strict": true,
    "skipLibCheck": true
  },
  "include": ["src"]
}
`)
  writeProjectFile(t, root, "proj/src/main.ts", "import { dep } from \"dep\";\nexport const x: number = dep;\n")
  project := filepath.Join(root, "proj")
  prog, diags, err := driver.LoadProgram(project, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || len(diags) != 0 {
    t.Fatalf("LoadProgram: diagnostics=%#v err=%v", diags, err)
  }
  defer prog.Close()

  var want []string
  for _, output := range []string{"dist/main.js", "dist/main.js.map", "types/main.d.ts", "types/main.d.ts.map"} {
    want = append(want, filepath.ToSlash(filepath.Join(project, filepath.FromSlash(output))))
  }
  for _, operation := range []struct {
    name string
    emit func(shimcompiler.WriteFile) ([]driver.Diagnostic, error)
  }{
    {"EmitAllRaw", func(write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
      _, diagnostics, err := prog.EmitAllRaw(write)
      return diagnostics, err
    }},
    {"EmitAll", func(write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
      _, diagnostics, err := prog.EmitAll(nil, write)
      return diagnostics, err
    }},
    {"EmitWithPluginTransformers", func(write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
      var transformed []string
      diagnostics, err := prog.EmitWithPluginTransformers([]driver.PluginTransform{func(ec *shimprinter.EmitContext, source *shimast.SourceFile) *shimast.SourceFile {
        transformed = append(transformed, filepath.Base(string(source.FileName())))
        return keptSource(ec, source)
      }}, write)
      if !slices.Equal(transformed, []string{"main.ts"}) {
        t.Errorf("the plugin transformed %q, though only main.ts has an output", transformed)
      }
      return diagnostics, err
    }},
    {"EmitIncremental", func(write shimcompiler.WriteFile) ([]driver.Diagnostic, error) {
      // Its diagnostics are those of the whole Program, which rightly say that
      // the package lies outside rootDir.
      _, _, _, err := prog.EmitIncremental(nil, write)
      return nil, err
    }},
  } {
    t.Run(operation.name, func(t *testing.T) {
      var written []string
      diagnostics, err := operation.emit(func(file shimtspath.RootedFilePath, _ string, _ *shimcompiler.WriteFileData) error {
        written = append(written, filepath.ToSlash(string(file)))
        return nil
      })
      if err != nil || len(diagnostics) != 0 {
        t.Fatalf("diagnostics=%#v err=%v", diagnostics, err)
      }
      slices.Sort(written)
      if !reflect.DeepEqual(written, want) {
        t.Fatalf("wrote %q, want %q", written, want)
      }
    })
  }
}
