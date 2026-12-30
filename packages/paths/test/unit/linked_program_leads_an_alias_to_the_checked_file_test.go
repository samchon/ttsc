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

// TestLinkedProgramLeadsAnAliasToTheCheckedFile verifies that an alias leads to
// the file that was type-checked when several files share its name.
//
// The compiler takes a TypeScript source for a JavaScript name, never tries .mts
// for a name without an extension, and puts a module suffix before the plain
// name. Another order in the plugin writes an import of a module that nobody
// checked, and the run then loads other code (samchon/ttsc#4045).
//
//  1. Load a project in which each alias has two files that could answer it, once
//     without module suffixes and once with one.
//  2. Apply the linked paths plugin and emit.
//  3. Compare the names in the output, of the imports and of require calls of the
//     same aliases, with literal expectations.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram, ApplyLinkedPlugins and EmitAllRaw run the real compiler and the registered plugin, and the names are read from the emitted JavaScript.
// @evidence contracts/testing.md#independent-expectations TypeScript documents the source behind a JavaScript name, the extensions that an import may omit and the order of moduleSuffixes. The authored layout gives each output, and no paths helper computes one.
// @evidence contracts/testing.md#distinguishing-cases Each pair of files has two outputs of different names. The pattern and the exact target of both.js part the two answers for one path. The require calls have no recorded resolution, so they fail alone if only the imports follow the compiler. Three aliases have a declaration first, which leaves the answer to the table of the plugin.
// @evidence contracts/testing.md#execution-ownership This named test/unit entry runs two noLib Programs in the shared utility Go process over t-owned projects and keeps the outputs in memory.
func TestLinkedProgramLeadsAnAliasToTheCheckedFile(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, `[{"name":"@ttsc/paths","stage":"transform","config":{"transform":"@ttsc/paths"}}]`)
  specifier := regexp.MustCompile(`(?:from |require\()"([^"]*)"`)
  for _, scenario := range []struct {
    label   string
    options string
    device  string
  }{
    {"without module suffixes", ``, "./device.js"},
    {"with a module suffix", `"moduleSuffixes":[".ios",""],`, "./device.ios.js"},
  } {
    t.Run(scenario.label, func(t *testing.T) {
      root := shared.SeedProject(t, map[string]string{
        "tsconfig.json": `{"compilerOptions":{` + scenario.options + `"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","noLib":true,"types":[],"allowJs":true,"jsx":"preserve","rootDir":"src","outDir":"dist","paths":{"@/*":["./src/*"],"both":["./src/both.js"],"@typed/*":["./src/types/*","./src/*"],"view":["./src/types/view.d.ts","./src/view.ts"],"api":["./src/api.d.ts"]}},"files":["src/main.ts","src/both.tsx","src/both.js","src/mixed.js","src/mixed.mts","src/device.ts","src/device.ios.ts","src/view.tsx","src/api.ts"]}`,
        "src/main.ts": `import { both } from "@/both.js";
import { both as exact } from "both";
import { mixed } from "@/mixed";
import { device } from "@/device";
import { both as typed } from "@typed/both.js";
import { view } from "view";
import { api } from "api";
declare const require: (name: string) => unknown;
export const imported = [both, exact, mixed, device, typed, view, api];
export const required = [
  require("@/both.js"),
  require("both"),
  require("@/mixed"),
  require("@/device"),
  require("@typed/both.js"),
  require("view"),
  require("api"),
];`,
        "src/both.tsx":        `export const both = 1;`,
        "src/both.js":         `export const both = 2;`,
        "src/mixed.js":        `export const mixed = 3;`,
        "src/mixed.mts":       `export const mixed = 4;`,
        "src/device.ts":       `export const device = 5;`,
        "src/device.ios.ts":   `export const device = 6;`,
        "src/view.tsx":        `export const view = 7;`,
        "src/api.ts":          `export const api = 8;`,
        "src/api.d.ts":        `export declare const api: number;`,
        "src/types/both.d.ts": `export declare const both: number;`,
        "src/types/view.d.ts": `export declare const view: number;`,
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
      var got []string
      for _, match := range specifier.FindAllStringSubmatch(written["main.js"], -1) {
        got = append(got, match[1])
      }
      names := []string{"./both.jsx", "./both.js", "./mixed.js", scenario.device, "./both.jsx", "./view.jsx", "./api.js"}
      if want := slices.Concat(names, names); !slices.Equal(got, want) {
        t.Errorf("main.js names the modules %q, want %q:\n%s", got, want, written["main.js"])
      }
    })
  }
}
