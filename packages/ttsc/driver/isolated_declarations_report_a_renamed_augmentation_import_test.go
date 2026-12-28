package driver

import (
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// TestIsolatedDeclarationsReportARenamedAugmentationImport verifies the import
// of an augmentation under isolatedDeclarations after a hook renamed it.
//
// Such a declaration cannot keep the import, and the compiler reports TS9026 at
// it. The compiler finds the augmentation by the name the source was loaded
// with, so a declaration written from the renamed import would lose the member
// without a word.
//
//  1. Import a value from a module that adds a member to the importer's type,
//     and rename the import in a linked hook.
//  2. Emit: TS9026 is reported at the authored import.
//  3. Require the renamed import in the JavaScript.
//
// @evidence contracts/testing.md#behavioral-verification A linked hook edits a real Program and the native emit writes it; findings and outputs are read.
// @evidence contracts/testing.md#independent-expectations TypeScript defines TS9026 for this import, and the hook's name is the only one the output may hold.
// @evidence contracts/testing.md#distinguishing-cases The declaration needs the authored name and the script the renamed one.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over one project in memory.
func TestIsolatedDeclarationsReportARenamedAugmentationImport(t *testing.T) {
  t.Parallel()
  const text = "import { marker } from \"@/dep\";\nmarker();\nexport interface Item {}\n"
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"rootDir":"src","outDir":"dist","declaration":true,"isolatedDeclarations":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"module":"esnext","moduleResolution":"bundler","target":"es2020","paths":{"@/*":["./src/*"]}},"include":["src"]}`)
  write("src/dep.ts", "export function marker(): void {}\ndeclare module \"./index\" { interface Item { extra: string } }\n")
  write("src/index.ts", text)
  program, diagnostics, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), LinkedPlugins: &[]PluginEntry{{Name: "alias", Stage: "transform", Plugin: &moduleNameRewrite{}}}})
  if err != nil || program == nil || len(diagnostics) != 0 {
    t.Fatalf("load: %v %v", diagnostics, err)
  }
  defer program.Close()
  outputs := map[string]string{}
  _, found, err := program.EmitAllRaw(func(name tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
    outputs[filepath.Base(string(name))] = text
    return nil
  })
  if err != nil {
    t.Fatal(err)
  }
  if len(found) != 1 || found[0].Code != 9026 || filepath.Base(found[0].File) != "index.ts" || found[0].Line != 1 {
    t.Errorf("the emit reports %v, want TS9026 at the import", found)
  }
  if script := outputs["index.js"]; !strings.Contains(script, `import { marker } from "./dep";`) {
    t.Errorf("the script lost the renamed import: %q", script)
  }
}
