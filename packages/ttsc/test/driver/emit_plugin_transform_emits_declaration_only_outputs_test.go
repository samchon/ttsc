package driver_test

import (
  "path/filepath"
  "reflect"
  "strings"
  "testing"

  shimast "github.com/microsoft/typescript-go/shim/ast"
  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimprinter "github.com/microsoft/typescript-go/shim/printer"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestEmitWithPluginTransformerEmitDeclarationOnlyOutputs Verifies declaration-only emission
// preserves declaration artifacts without running the JavaScript transformer.
//
// Declaration-only output belongs to the delegated native declaration emitter. An
// observable JavaScript callback must remain idle while nonempty declaration and
// declaration-map artifacts match the raw output set, separating this branch
// from a mixed JavaScript build. This entry does not compare artifact bytes.
//
// 1. Emit the declaration-only fixture through raw and transformed emission.
// 2. Require matching artifact names, nonempty declarations, no JavaScript output and no JS transformer invocation.
//
// @evidence contracts/testing.md#behavioral-verification Calls actual declaration-only emission and requires no JS transform call, no index.js, two nonempty declaration artifacts and complete output-set parity with raw emission.
// @evidence contracts/testing.md#independent-expectations Authored emitDeclarationOnly/declarationMap options independently require declaration artifacts and exclude JavaScript; raw native emitter independently owns output-set compatibility.
// @evidence contracts/testing.md#distinguishing-cases Observable identity-transform callback must remain idle, contrasting mixed JS/declaration emission in the sibling entry.
// @evidence contracts/testing.md#execution-ownership The owning Go driver unit uses its actual Program and emit APIs with local output maps and deferred Program close, without invoking an executable host.
func TestEmitWithPluginTransformerEmitDeclarationOnlyOutputs(t *testing.T) {
  root := t.TempDir()
  writeProjectFile(t, root, "tsconfig.json", `{
  "compilerOptions": {
    "lib":["es5"],"skipDefaultLibCheck":true,
    "module": "commonjs",
    "target": "es2020",
    "rootDir": "src",
    "outDir": "dist",
    "declaration": true,
    "declarationMap": true,
    "emitDeclarationOnly": true,
    "strict": true
  },
  "include": ["src"]
}
`)
  writeProjectFile(t, root, "src/index.ts", strings.Join([]string{
    "export interface Payload {",
    "  readonly label: string;",
    "}",
    "export declare const payload: Payload;",
    "",
  }, "\n"))

  prog, diags, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{})
  if err != nil {
    t.Fatal(err)
  }
  if len(diags) != 0 {
    t.Fatalf("unexpected config diagnostics: %#v", diags)
  }
  defer prog.Close()

  raw := map[string]string{}
  if _, emitDiags, err := prog.EmitAllRaw(func(fileName shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    raw[filepath.Base(string(fileName))] = text
    return nil
  }); err != nil || len(emitDiags) != 0 {
    t.Fatalf("raw emit mismatch: diags=%#v err=%v", emitDiags, err)
  }

  transformCalled := false
  plugin := map[string]string{}
  transform := func(_ *shimprinter.EmitContext, sf *shimast.SourceFile) *shimast.SourceFile {
    transformCalled = true
    return sf
  }
  if emitDiags, err := prog.EmitWithPluginTransformer(transform, func(fileName shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    plugin[filepath.Base(string(fileName))] = text
    return nil
  }); err != nil || len(emitDiags) != 0 {
    t.Fatalf("plugin emit mismatch: diags=%#v err=%v", emitDiags, err)
  }

  if transformCalled {
    t.Fatal("JavaScript transform ran during emitDeclarationOnly")
  }
  if got, want := sortedStringKeys(plugin), sortedStringKeys(raw); !reflect.DeepEqual(got, want) {
    t.Fatalf("plugin emit output set mismatch:\n  got  %v\n  want %v", got, want)
  }
  if _, ok := plugin["index.js"]; ok {
    t.Fatalf("emitDeclarationOnly unexpectedly emitted JavaScript: %v", sortedStringKeys(plugin))
  }
  for _, name := range []string{"index.d.ts", "index.d.ts.map"} {
    if plugin[name] == "" {
      t.Fatalf("%s was not emitted; got keys %v", name, sortedStringKeys(plugin))
    }
  }
}
