package paths_test

import (
  "path/filepath"
  "regexp"
  "slices"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  _ "github.com/samchon/ttsc/packages/paths/driver"
  "github.com/samchon/ttsc/packages/ttsc/driver"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestLinkedProgramResolvesAnAliasForEachImporter verifies that an alias names in
// each place the module that the compiler found for that place.
//
// An ES import may not name a directory or omit an extension. Where the target of
// an alias does either and a package of the same name is installed, the compiler
// gives an ES import the package and a CommonJS one the source. One file can hold
// both. A single answer would load another module than the one that was
// type-checked.
//
//  1. Load a project whose ES and CommonJS modules import the same aliases, one
//     of a directory, one of a file without its extension and one of a file with
//     it. Each kind of module comes first once.
//  2. Add files that name one alias in both modes: by `import()` in a CommonJS
//     file, and by `import x = require()` and by `require()` in an ES module.
//  3. Apply the linked paths plugin and emit.
//  4. Compare the specifiers of every output with literal expectations.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram, ApplyLinkedPlugins and EmitAllRaw run the real compiler and the registered plugin, and the specifiers are read from the emitted JavaScript.
// @evidence contracts/testing.md#independent-expectations Node's rules for ES modules, the installed packages and the authored layout give each specifier. No paths helper computes one, and the emitted text is not executed.
// @evidence contracts/testing.md#distinguishing-cases An answer kept by the specifier alone is wrong for the module that comes second, in either order, and one kept by the file is wrong for one of the two modes in it. The alias with an extension resolves to the source in both kinds.
// @evidence contracts/testing.md#execution-ownership This named test/unit entry runs two noLib Programs in the shared utility Go process over t-owned projects. No native producer, installer or subprocess is involved.
func TestLinkedProgramResolvesAnAliasForEachImporter(t *testing.T) {
  source := `import { value as directory } from "folder";
import { value as file } from "bare";
import { value as exact } from "exact";
export const values = [directory, file, exact];`
  // The compiler adds an import of "module" for `import x = require()`.
  specifier := regexp.MustCompile(`(?:from |require\(|import\()"([^"]*(?:folder|bare|exact)[^"]*)"`)
  t.Setenv(driver.LinkedPluginsEnv, `[{"name":"@ttsc/paths","stage":"transform","config":{"transform":"@ttsc/paths"}}]`)
  for name, roots := range map[string]string{
    "ES module first": `"src/main.mts","src/main.cts"`,
    "CommonJS first":  `"src/main.cts","src/main.mts"`,
  } {
    t.Run(name, func(t *testing.T) {
      root := shared.SeedProject(t, map[string]string{
        "tsconfig.json":                    `{"compilerOptions":{"target":"ES2022","module":"NodeNext","moduleResolution":"NodeNext","noLib":true,"types":[],"paths":{"folder":["./src/folder"],"bare":["./src/bare"],"exact":["./src/exact.cts"]},"outDir":"dist","rootDir":"src"},"files":[` + roots + `,"src/dynamic.cts","src/assigned.mts","src/called.mts","src/folder/index.ts","src/bare.ts"]}`,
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
        "src/dynamic.cts": `import { value } from "folder";
export const values = [value, import("folder")];`,
        "src/assigned.mts": `import { value } from "folder";
import assigned = require("folder");
export const values = [value, assigned.value];`,
        "src/called.mts": `import { value } from "folder";
declare const require: (name: string) => unknown;
export const values = [value, require("folder")];`,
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
      for output, want := range map[string][]string{
        "main.mjs":     {"folder", "bare", "./exact.cjs"},
        "main.cjs":     {"./folder/index.js", "./bare.js", "./exact.cjs"},
        "dynamic.cjs":  {"./folder/index.js", "folder"},
        "assigned.mjs": {"folder", "./folder/index.js"},
        "called.mjs":   {"folder", "./folder/index.js"},
      } {
        var got []string
        for _, match := range specifier.FindAllStringSubmatch(written[output], -1) {
          got = append(got, match[1])
        }
        if !slices.Equal(got, want) {
          t.Errorf("%s names the modules %q, want %q:\n%s", output, got, want, written[output])
        }
      }
    })
  }
}
