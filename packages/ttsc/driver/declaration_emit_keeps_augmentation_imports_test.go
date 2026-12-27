package driver

import (
  "fmt"
  "path/filepath"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/compiler"
  "github.com/microsoft/typescript-go/shim/tspath"
)

// Verifies that a renamed import still carries a module augmentation (#3544).
//
//  1. Import a value from a module which adds a member to the importer's Item.
//  2. Rewrite its name with a program hook or an emit callback.
//  3. Check declarations and scripts before and after diagnostics.
//  4. Keep a visible binding and omit a binding with no augmentation.
//
// @evidence contracts/testing.md#behavioral-verification Native declaration emit follows a program hook, a JavaScript callback and a targeted write from the edited program.
// @evidence contracts/testing.md#independent-expectations The exported Item needs dep.ts to supply extra. The marker call needs a runtime binding but exposes no type. Re-exporting marker changes that. Removing the augmentation leaves no public dependency.
// @evidence contracts/testing.md#distinguishing-cases Whole, incremental and file writes use different gates. The no-augmentation and re-export cases reject unconditional or duplicate side-effect imports.
// @evidence contracts/testing.md#execution-ownership TestDeclarationEmitKeepsAugmentationImports uses the driver library on memory files with no installed consumers or processes.
func TestDeclarationEmitKeepsAugmentationImports(t *testing.T) {
  for _, row := range []struct {
    name, dependency, extra, want string
  }{
    {"augmentation", `declare module "./index" { interface Item { extra: string } }`, "", `import "./dep";`},
    {"visible", `declare module "./index" { interface Item { extra: string } }`, "export { marker };", `import { marker } from "./dep";`},
    {"ordinary", "", "", ""},
  } {
    root := newMemoryProject(t)
    write := residentFixtureWriter(t, root)
    write("tsconfig.json", `{"compilerOptions":{"rootDir":"src","outDir":"dist","declaration":true,"noEmitOnError":true,"types":[],"lib":["es5"],"skipDefaultLibCheck":true,"module":"esnext","moduleResolution":"bundler","target":"es2020","paths":{"@/*":["./src/*"]}},"include":["src"]}`)
    write("src/dep.ts", "export function marker(): void {}\n"+row.dependency+"\n")
    index := write("src/index.ts", "import { marker } from \"@/dep\";\nmarker();\nexport interface Item {}\n"+row.extra+"\n")
    for _, callback := range []bool{false, true} {
      for _, first := range []bool{false, true} {
        t.Run(fmt.Sprintf("%s/callback=%v/reportFirst=%v", row.name, callback, first), func(t *testing.T) {
          options := LoadProgramOptions{}
          if first {
            options.TsgoArgs = []string{"--incremental", "--tsBuildInfoFile", "dist/state.tsbuildinfo"}
          }
          if !callback {
            options.LinkedPlugins = &[]PluginEntry{{Name: "alias", Stage: "transform", Plugin: &moduleNameRewrite{}}}
          }
          session := openResidentSession(t, root, options)
          defer session.Close()
          p := session.Program()
          if first {
            if got := p.Diagnostics(); len(got) != 0 {
              t.Fatalf("initial diagnostics: %v", got)
            }
          }
          outputs := map[string]string{}
          writer := func(name tspath.RootedFilePath, text string, _ *compiler.WriteFileData) error {
            if _, duplicate := outputs[filepath.Base(string(name))]; duplicate {
              t.Errorf("duplicate write %s", name)
            }
            outputs[filepath.Base(string(name))] = text
            return nil
          }
          check := func(got []Diagnostic, err error) {
            t.Helper()
            declaration, script := outputs["index.d.ts"], outputs["index.js"]
            if err != nil || len(got) != 0 || !strings.Contains(declaration, "interface Item") || !strings.Contains(script, `import { marker } from "./dep";`) || strings.Count(script, "./dep") != 1 {
              t.Fatalf("wrong emit result %v %v %v", got, err, outputs)
            }
            if row.want == "" {
              if strings.Contains(declaration, "import") {
                t.Errorf("unneeded import in %q", declaration)
              }
            } else if !strings.Contains(declaration, row.want) || strings.Count(declaration, "./dep") != 1 || strings.Contains(declaration, "@/dep") {
              t.Errorf("declaration lost augmentation import %q: %q", row.want, declaration)
            }
          }
          if callback {
            check(p.EmitWithPluginTransformer(rewriteEmitAlias, writer))
          } else {
            _, got, err := p.EmitAllRaw(writer)
            check(got, err)
          }
          if got := p.Diagnostics(); len(got) != 0 {
            t.Errorf("report after declaration emit: %v", got)
          }
          if first {
            if outputs["state.tsbuildinfo"] == "" {
              t.Error("missing initial build information")
            }
            clear(outputs)
            result, got, _, err := p.EmitIncremental(nil, writer)
            check(got, err)
            if result == nil || result.EmitSkipped || outputs["state.tsbuildinfo"] == "" || len(outputs) != 5 {
              t.Errorf("incomplete incremental emit: %v %v", result, outputs)
            }
          }
          clear(outputs)
          _, got, err := p.EmitFile(nil, p.SourceFile(index), writer)
          check(got, err)
        })
      }
    }
  }
}
