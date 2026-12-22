package driver_test

import (
  "encoding/json"
  "maps"
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"
)

// TestDriverProgramSourcesAndRawEmit verifies that a Program lists its own
// sources with their text, and that a raw emit hands every output to the caller
// and none to the disk.
//
// A host walks SourceFiles to transform what it will write. A declaration file
// in that list would be transformed for nothing, and an output that reaches the
// disk by itself stands where the host's own should.
//
//  1. Load three modules and a declaration file, with maps and declarations on.
//  2. Require the modules alone in SourceFiles, each with its authored text and
//     the same file by name.
//  3. Emit through a writer that keeps the texts in memory. Require script,
//     declaration and both maps of each module, and no output folder.
//  4. Require output keys to stay relative for names that only begin like a
//     parent folder.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram gives SourceFiles and SourceFile, EmitAllRaw calls the writer, and TransformOutputKey is called for three paths.
// @evidence contracts/testing.md#independent-expectations The authored files give the texts and the population, and the options name four outputs for each module.
// @evidence contracts/testing.md#distinguishing-cases A declaration file stands beside the modules, one of them in a nested folder and one with types only; `..src` stands beside a real parent.
// @evidence contracts/testing.md#execution-ownership This Go unit loads one Program over a temporary project in process. The graph of a Program has its own case.
func TestDriverProgramSourcesAndRawEmit(t *testing.T) {
  root := t.TempDir()
  outside := filepath.ToSlash(filepath.Join(filepath.Dir(root), "outside", "main.ts"))
  for path, want := range map[string]string{
    filepath.Join(root, "..src", "main.ts"):  "..src/main.ts",
    filepath.Join(root, "..dist", "main.js"): "..dist/main.js",
    filepath.FromSlash(outside):              outside,
  } {
    if key := driver.TransformOutputKey(root, path); key != want {
      t.Errorf("%s has the key %q, want %q", path, key, want)
    }
  }

  sources := map[string]string{
    "index.ts":            "export const value = 1;\n",
    "src/main.ts":         "import type { Model } from \"./nested/model\";\nexport const upper: string = \"api-ok\";\nexport const model: Model = { value: upper };\n",
    "src/nested/model.ts": "export interface Model { value: string }\n",
  }
  names := slices.Sorted(maps.Keys(sources))
  for name, text := range sources {
    writeProjectFile(t, root, name, text)
  }
  writeProjectFile(t, root, "types.d.ts", "export interface Named { name: string }\n")
  writeProjectFile(t, root, "tsconfig.json", `{"compilerOptions":{"lib":["es5"],"skipDefaultLibCheck":true,"types":[],"strict":true,"module":"commonjs","target":"es2022","rootDir":".","outDir":"bin","declaration":true,"declarationMap":true,"sourceMap":true},"files":["types.d.ts","`+strings.Join(names, `","`)+`"]}`)
  program, diagnostics, err := driver.LoadProgram(root, "tsconfig.json", driver.LoadProgramOptions{ForceEmit: true})
  if err != nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", err, diagnostics)
  }
  defer program.Close()
  var found []string
  for _, source := range program.SourceFiles() {
    name := driver.TransformOutputKey(root, string(source.FileName()))
    found = append(found, name)
    if source.Text() != sources[name] || program.SourceFile(filepath.Join(root, filepath.FromSlash(name))) != source {
      t.Errorf("%s is not the authored source: %q", name, source.Text())
    }
  }
  slices.Sort(found)
  if !slices.Equal(found, names) {
    t.Errorf("the sources are %v, want %v", found, names)
  }

  emitted := map[string]string{}
  if _, diagnostics, err := program.EmitAllRaw(func(file shimtspath.RootedFilePath, text string, _ *shimcompiler.WriteFileData) error {
    emitted[driver.TransformOutputKey(root, string(file))] = text
    return nil
  }); err != nil || len(diagnostics) != 0 {
    t.Fatalf("emit: %v %v", err, diagnostics)
  }
  var want []string
  for _, name := range names {
    for _, suffix := range []string{".js", ".js.map", ".d.ts", ".d.ts.map"} {
      want = append(want, "bin/"+strings.TrimSuffix(name, ".ts")+suffix)
    }
  }
  slices.Sort(want)
  if got := sortedKeys(emitted); !slices.Equal(got, want) {
    t.Errorf("the emit wrote %v, want %v", got, want)
  }
  for name, text := range emitted {
    if text == "" || strings.HasSuffix(name, ".map") && !json.Valid([]byte(text)) {
      t.Errorf("%s holds %q", name, text)
    }
  }
  if !strings.Contains(emitted["bin/index.js"], "exports.value = 1;") || !strings.Contains(emitted["bin/src/main.js"], `exports.upper = "api-ok";`) || !strings.Contains(emitted["bin/src/main.d.ts"], "upper: string") {
    t.Errorf("the outputs lost their sources: %v", emitted)
  }
  if _, err := os.Lstat(filepath.Join(root, "bin")); !os.IsNotExist(err) {
    t.Errorf("the emit left an output folder: %v", err)
  }
}
