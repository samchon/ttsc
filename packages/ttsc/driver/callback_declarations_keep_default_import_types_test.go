package driver

import (
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// Verifies that declaration inference survives a callback rename (#3554).
//
//  1. Load a mapped default import with resident diagnostics enabled.
//  2. Rewrite the import with and without a prior report and noEmitOnError.
//  3. Compare the JavaScript name, inferred declaration and next report.
//
// @evidence contracts/testing.md#behavioral-verification A callback changes a compiler literal before native declaration emit. Both outputs and diagnostics come from the loaded Program.
// @evidence contracts/testing.md#independent-expectations The imported function declares a number return type. Only the output module name changes.
// @evidence contracts/testing.md#distinguishing-cases A default import has no named bindings to inspect for augmentations. The unchecked resident emit must still infer the same type as the guarded and previously checked cases.
// @evidence contracts/testing.md#execution-ownership TestCallbackDeclarationsKeepDefaultImportTypes uses an in-memory session per case and collects artifacts without disk writes.
func TestCallbackDeclarationsKeepDefaultImportTypes(t *testing.T) {
  for _, guard := range []bool{false, true} {
    for _, first := range []bool{false, true} {
      t.Run(fmt.Sprintf("guard=%v/reportFirst=%v", guard, first), func(t *testing.T) {
        root := newMemoryProject(t)
        write := residentFixtureWriter(t, root)
        write("tsconfig.json", fmt.Sprintf(`{"compilerOptions":{"declaration":true,"noEmitOnError":%t,"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"rootDir":"src","outDir":"dist","module":"commonjs","target":"es2020","paths":{"@/*":["./src/*"]}},"include":["src"]}`, guard))
        write("src/dep.ts", "export default function make(): number { return 42; }\n")
        write("src/index.ts", "import make from \"@/dep\"; export const item = make();\n")
        session := openResidentSession(t, root, LoadProgramOptions{IncrementalDiagnostics: true})
        defer session.Close()
        p := session.Program()
        if first {
          if got := p.Diagnostics(); len(got) != 0 {
            t.Fatalf("initial diagnostics: %v", got)
          }
        }
        outputs := map[string]string{}
        got, err := p.EmitWithPluginTransformer(rewriteEmitAlias, func(name tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
          outputs[filepath.Base(string(name))] = text
          return nil
        })
        if err != nil || len(got) != 0 {
          t.Fatalf("callback emit: %v %v", got, err)
        }
        if js := outputs["index.js"]; !strings.Contains(js, `"./dep"`) || strings.Contains(js, "@/dep") {
          t.Errorf("callback did not rename default import: %q", js)
        }
        if dts := outputs["index.d.ts"]; !strings.Contains(dts, "item: number") {
          t.Errorf("callback lost default import return type: %q", dts)
        }
        if got := p.Diagnostics(); len(got) != 0 {
          t.Errorf("report after callback: %v", got)
        }
      })
    }
  }
}
