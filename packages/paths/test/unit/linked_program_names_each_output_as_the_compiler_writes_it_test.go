package paths_test

import (
  "path"
  "path/filepath"
  "regexp"
  "slices"
  "strings"
  "testing"

  shimcompiler "github.com/microsoft/typescript-go/shim/compiler"
  shimtspath "github.com/microsoft/typescript-go/shim/tspath"

  "github.com/samchon/ttsc/packages/ttsc/driver"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestLinkedProgramNamesEachOutputAsTheCompilerWritesIt verifies that an alias
// becomes the name of a file that the compiler writes, for a source of each kind.
//
// Only the options tell what the output of a source is called and where it goes.
// A name that nobody writes type-checks and fails at run time, as the script in
// the place of a JSON file did (#680).
//
//  1. Emit a project with a source of each kind, with a rootDir and without one
//     and with both treatments of JSX, and compare the names in the output of its
//     main file.
//  2. Require the compiler to have written each file that a rewritten name leads
//     to.
//  3. Emit declarations alone, which name a module by its script.
//  4. Emit a project in place, where a JSON file is its own output.
//
// @evidence contracts/testing.md#behavioral-verification LoadProgram, ApplyLinkedPlugins and EmitAllRaw run the real compiler and the registered plugin. The names are read from the emitted text and compared whole.
// @evidence contracts/testing.md#independent-expectations TypeScript documents the extension of each output, and the authored layout gives each folder. The names are written out, and the writes of the compiler confirm every one of them.
// @evidence contracts/testing.md#distinguishing-cases The main file lies in the source folder once and above it once, so an output root other than the folder of the config gives another name. The two JSX options part .js from .jsx. An alias without the extension of a JSON file stays, although that file is in the Program under its full name.
// @evidence contracts/testing.md#execution-ownership This named test/unit entry runs four noLib Programs in the shared utility Go process over t-owned projects and keeps the outputs in memory.
func TestLinkedProgramNamesEachOutputAsTheCompilerWritesIt(t *testing.T) {
  t.Setenv(driver.LinkedPluginsEnv, pathsManifest(t))
  specifier := regexp.MustCompile(`from "([^"]*)"`)
  // emit returns the names in output and all files that the compiler writes, by
  // their paths below the project.
  emit := func(t *testing.T, files map[string]string, output string) ([]string, map[string]string) {
    t.Helper()
    root := shared.SeedProject(t, files)
    prog, diagnostics, err := driver.LoadProgram(root, filepath.Join(root, "tsconfig.json"), driver.LoadProgramOptions{SingleThreaded: true, TsgoArgs: []string{}})
    if err != nil || len(diagnostics) != 0 || prog == nil {
      t.Fatalf("load: program=%v diagnostics=%v error=%v", prog != nil, diagnostics, err)
    }
    defer prog.Close()
    if err := prog.ApplyLinkedPlugins(); err != nil {
      t.Fatal(err)
    }
    written := map[string]string{}
    _, diagnostics, err = prog.EmitAllRaw(func(name shimtspath.RootedFilePath, contents string, _ *shimcompiler.WriteFileData) error {
      written[strings.TrimPrefix(string(name), filepath.ToSlash(root)+"/")] = contents
      return nil
    })
    if err != nil || len(diagnostics) != 0 {
      t.Fatalf("emit: diagnostics=%v error=%v", diagnostics, err)
    }
    if _, ok := written[output]; !ok {
      t.Fatalf("missing %s in %v", output, written)
    }
    var names []string
    for _, match := range specifier.FindAllStringSubmatch(written[output], -1) {
      names = append(names, match[1])
    }
    return names, written
  }

  const (
    common = `"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","noLib":true,"types":[],"outDir":"dist"`
    source = `import { script } from "@/script";
import { view } from "@/view";
import { legacy } from "@/legacy";
import { widget } from "@/widget";
import { typed } from "@/typed.mjs";
import { plain } from "@/plain.mjs";
import { assigned } from "@/assigned.cjs";
import { old } from "@/old.cjs";
import data from "@/data.json";
import nested from "@/config/data.config.json";
import only from "@/only.json";
import bare from "@/only";
export const value = [script, view, legacy, widget, typed, plain, assigned, old, data, nested, only, bare];`
  )
  for _, scenario := range []struct {
    label   string
    options string
    main    string
    output  string
    want    []string
  }{
    {
      "a rootDir and JSX for the runtime", `,"rootDir":"src","jsx":"react"`, "src/main.ts", "dist/main.js",
      []string{
        "./script.js", "./view.js", "./legacy.js", "./widget.js", "./typed.mjs", "./plain.mjs",
        "./assigned.cjs", "./old.cjs", "./data.json", "./config/data.config.json", "./only.json", "@/only",
      },
    },
    {
      "no rootDir and preserved JSX", `,"jsx":"preserve"`, "main.ts", "dist/main.js",
      []string{
        "./src/script.js", "./src/view.jsx", "./src/legacy.js", "./src/widget.jsx", "./src/typed.mjs", "./src/plain.mjs",
        "./src/assigned.cjs", "./src/old.cjs", "./src/data.json", "./src/config/data.config.json", "./src/only.json", "@/only",
      },
    },
  } {
    t.Run(scenario.label, func(t *testing.T) {
      names, written := emit(t, map[string]string{
        "tsconfig.json":               `{"compilerOptions":{` + common + scenario.options + `,"allowJs":true,"resolveJsonModule":true,"paths":{"@/*":["./src/*"]}},"files":["` + scenario.main + `"]}`,
        scenario.main:                 source,
        "src/script.ts":               `export const script = 1;`,
        "src/view.tsx":                `export const view = 2;`,
        "src/legacy.js":               `export const legacy = 3;`,
        "src/widget.jsx":              `export const widget = 4;`,
        "src/typed.mts":               `export const typed = 5;`,
        "src/plain.mjs":               `export const plain = 6;`,
        "src/assigned.cts":            `export const assigned = 7;`,
        "src/old.cjs":                 `export const old = 8;`,
        "src/data.json":               `{ "data": 9 }`,
        "src/config/data.config.json": `{ "nested": 10 }`,
        "src/only.json":               `{ "only": 11 }`,
      }, scenario.output)
      if !slices.Equal(names, scenario.want) {
        t.Errorf("%s names %q, want %q", scenario.output, names, scenario.want)
      }
      for _, name := range names {
        if target := path.Join(path.Dir(scenario.output), name); strings.HasPrefix(name, ".") {
          if _, ok := written[target]; !ok {
            t.Errorf("the compiler wrote no %s, which %s names", target, scenario.output)
          }
        }
      }
    })
  }

  names, _ := emit(t, map[string]string{
    "tsconfig.json": `{"compilerOptions":{` + common + `,"rootDir":"src","declaration":true,"emitDeclarationOnly":true,"paths":{"@/*":["./src/*"]}},"files":["src/main.ts"]}`,
    "src/main.ts":   `export { script } from "@/script";`,
    "src/script.ts": `export const script = 1;`,
  }, "dist/main.d.ts")
  if want := []string{"./script.js"}; !slices.Equal(names, want) {
    t.Errorf("a declaration file names %q, want %q", names, want)
  }

  names, written := emit(t, map[string]string{
    "tsconfig.json": `{"compilerOptions":{"target":"ES2022","module":"ESNext","moduleResolution":"Bundler","noLib":true,"types":[],"resolveJsonModule":true,"rootDir":".","outDir":".","paths":{"@/*":["./*"]}},"files":["main.ts"]}`,
    "main.ts":       `import data from "@/data.json"; export const value = data;`,
    "data.json":     `{ "data": 1 }`,
  }, "main.js")
  if want := []string{"./data.json"}; !slices.Equal(names, want) {
    t.Errorf("an output in place names %q, want %q", names, want)
  }
  if _, ok := written["data.json"]; ok {
    t.Error("the compiler wrote a JSON file over itself")
  }
}
