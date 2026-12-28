package paths_test

import (
  "path/filepath"
  "regexp"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  _ "github.com/samchon/ttsc/packages/paths/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestLinkedProgramResolvesAnAliasForEachImporter verifies that an alias names in
// each file the module that the compiler found for that file.
//
// An ES module may not name a directory or omit an extension. Where the target of
// an alias does either and a package of the same name is installed, the compiler
// gives an ES module the package and a CommonJS file the source. One answer for
// both would load another module than the one that was type-checked.
//
//  1. Load a project whose ES and CommonJS modules import the same aliases, one
//     of a directory, one of a file without its extension and one of a file with
//     it. Each kind of module comes first once.
//  2. Apply the linked paths plugin and emit.
//  3. Compare the specifiers of both outputs with literal expectations.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram, ApplyLinkedPlugins and EmitAllRaw run the real compiler and the registered plugin, and the specifiers are read from the emitted JavaScript.
// @evidence contracts/testing.md#independent-expectations Node's rules for ES modules, the installed packages and the authored layout give each specifier. No paths helper computes one, and the emitted text is not executed.
// @evidence contracts/testing.md#distinguishing-cases An answer kept by the specifier alone is wrong for the module that comes second, in either order. The alias with an extension resolves to the source in both kinds.
// @evidence contracts/testing.md#execution-ownership This named test/unit entry runs two noLib Programs in the shared utility Go process over t-owned projects. No native producer, installer or subprocess is involved.
func TestLinkedProgramResolvesAnAliasForEachImporter(t *testing.T) {
  source := `import { value as directory } from "folder";
import { value as file } from "bare";
import { value as exact } from "exact";
export const values = [directory, file, exact];`
  specifier := regexp.MustCompile(`(?:from |require\()"([^"]*)"`)
  t.Setenv(driver.LinkedPluginsEnv, `[{"name":"@ttsc/paths","stage":"transform","config":{"transform":"@ttsc/paths"}}]`)
  for name, roots := range map[string]string{
    "ES module first": `"src/main.mts","src/main.cts"`,
    "CommonJS first":  `"src/main.cts","src/main.mts"`,
  } {
    t.Run(name, func(t *testing.T) {
      root := shared.SeedProject(t, map[string]string{
        "tsconfig.json":                    `{"compilerOptions":{"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","noLib":true,"types":[],"paths":{"folder":["./src/folder"],"bare":["./src/bare"],"exact":["./src/exact.cts"]},"outDir":"dist","rootDir":"src"},"files":[` + roots + `,"src/folder/index.ts","src/bare.ts"]}`,
        "package.json":                     `{"type":"commonjs"}`,
        "node_modules/folder/package.json": `{"name":"folder","version":"1.0.0","types":"./index.d.ts"}`,
        "node_modules/folder/index.d.ts":   `export declare const value: number;`,
        "node_modules/bare/package.json":   `{"name":"bare","version":"1.0.0","types":"./index.d.ts"}`,
        "node_modules/bare/index.d.ts":     `export declare const value: number;`,
        "src/folder/index.ts":              `export const value = 1;`,
        "src/bare.ts":                      `export const value = 2;`,
        "src/exact.cts":                    `export const value = 3;`,
        "src/main.mts":                     source,
        "src/main.cts":                     source,
      })
      prog, diagnostics, err := driver.LoadProgram(root, filepath.Join(root, "tsconfig.json"), driver.LoadProgramOptions{SingleThreaded: true, ForceEmit: true, TsgoArgs: []string{}})
      if err != nil || len(diagnostics) != 0 || prog == nil {
        t.Fatalf("load: program=%v diagnostics=%v error=%v", prog != nil, diagnostics, err)
      }
      defer prog.Close()
      if err := prog.ApplyLinkedPlugins(); err != nil {
        t.Fatal(err)
      }
      written := map[string]string{}
      _, diagnostics, err = prog.EmitAllRaw(func(name shimtspath.RootedFilePath, contents string, _ *shimcompiler.WriteFileData) error {
        written[filepath.Base(string(name))] = contents
        return nil
      })
      if err != nil || len(diagnostics) != 0 {
        t.Fatalf("emit: diagnostics=%v error=%v", diagnostics, err)
      }
      for output, want := range map[string][3]string{
        "main.mjs": {"folder", "bare", "./exact.cjs"},
        "main.cjs": {"./folder/index.js", "./bare.js", "./exact.cjs"},
      } {
        matches := specifier.FindAllStringSubmatch(written[output], -1)
        if len(matches) != len(want) {
          t.Errorf("%s names %d modules:\n%s", output, len(matches), written[output])
          continue
        }
        for index, match := range matches {
          if match[1] != want[index] {
            t.Errorf("%s names the module %q, want %q", output, match[1], want[index])
          }
        }
      }
    })
  }
}
