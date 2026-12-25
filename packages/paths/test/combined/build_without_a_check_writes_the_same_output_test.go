package combined_test

import (
  "bytes"
  "encoding/json"
  "maps"
  "os"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/utility"

  shared "github.com/samchon/ttsc/packages/paths/test/internal/shared"
)

// TestBuildWithoutACheckWritesTheSameOutput verifies that the utility plugins
// give one output with a type check and without one.
//
// The compiler decides from types which imports and exports the JavaScript
// keeps, what a const enum member becomes and what a declaration infers. It
// resolved an alias only when it first needed it, which without a check is after
// the paths plugin rewrote the specifier, so a type stayed in the JavaScript as
// an export that no module has. An import whose only use the strip plugin
// removes was kept or dropped by the same accident, and a generator whose only
// yield it removes was declared to yield nothing (samchon/ttsc#2911).
//
//  1. Build one project with noCheck off and on: a type exported through a named
//     import and through a re-export, a const enum, an inferred declaration, an
//     import and a yield used only by stripped statements, and a module under
//     `// @ts-nocheck`, which no build checks.
//  2. Require that the JavaScript exports no type, inlines the constant and keeps
//     the import, and that the declarations name the interface and the yield.
//  3. Require every file of both builds equal.
//
// @evidence contracts/testing.md#behavioral-verification RunBuildWithIO builds one project twice through the registered plugins, and the files on disk are compared.
// @evidence contracts/testing.md#independent-expectations What each module may export follows from the authored declarations: the interface and the const enum have no value, and the enum member is 3.
// @evidence contracts/testing.md#distinguishing-cases A module that no build checks stands beside checked ones, so an answer that comes from the check alone fails in the checked build as well.
// @evidence contracts/testing.md#execution-ownership The combined package links all three plugins. The test builds a temporary project in the Go test process, reads JSON configs and starts nothing.
func TestBuildWithoutACheckWritesTheSameOutput(t *testing.T) {
  const reader = `import { Shop, Level, make } from "@lib/shop";
export { Shop };
export type { Shop as Typed } from "@lib/shop";
export { Shop as Again, shop } from "@lib/shop";
export const level = Level.High;
export const made = make();
`
  builds := []map[string]string{}
  for _, noCheck := range []string{"false", "true"} {
    root := shared.SeedProject(t, map[string]string{
      "tsconfig.json":      `{"compilerOptions":{"noCheck":` + noCheck + `,"target":"ES2022","lib":["ES2015"],"module":"ES2022","moduleResolution":"bundler","types":[],"strict":true,"declaration":true,"paths":{"@lib/*":["./src/lib/*"]},"outDir":"dist","rootDir":"src"},"include":["src"]}`,
      "banner.config.json": `{"text":"Combined"}`,
      "strip.config.json":  `{"calls":["trace"],"statements":[]}`,
      "src/lib/shop.ts":    "export interface Shop {\n  id: string;\n}\nexport const enum Level {\n  High = 3,\n}\nexport const shop: Shop = { id: \"a\" };\nexport const make = (): Shop => shop;\nexport const trace = (_value?: unknown): void => {};\n",
      "src/reader.ts":      reader,
      "src/silent.ts":      "// @ts-nocheck\n" + reader,
      "src/stripped.ts":    "import { trace } from \"@lib/shop\";\ntrace();\nexport const kept = 1;\nexport function* steps() {\n  trace(yield 1);\n}\n",
    })
    manifest, err := json.Marshal([]map[string]any{
      {"name": "@ttsc/banner", "stage": "transform", "config": map[string]any{"transform": "@ttsc/banner", "configFile": filepath.Join(root, "banner.config.json")}},
      {"name": "@ttsc/paths", "stage": "transform", "config": map[string]any{"transform": "@ttsc/paths"}},
      {"name": "@ttsc/strip", "stage": "transform", "config": map[string]any{"transform": "@ttsc/strip", "configFile": filepath.Join(root, "strip.config.json")}},
    })
    if err != nil {
      t.Fatal(err)
    }
    var stdout, stderr bytes.Buffer
    if status := utility.RunBuildWithIO([]string{"--cwd", root, "--emit", "--plugins-json", string(manifest)}, &stdout, &stderr); status != 0 {
      t.Fatalf("noCheck %s: status=%d stdout=%s stderr=%s", noCheck, status, stdout.String(), stderr.String())
    }
    outputs := map[string]string{}
    for _, name := range []string{"lib/shop", "reader", "silent", "stripped"} {
      for _, extension := range []string{".js", ".d.ts"} {
        text, err := os.ReadFile(filepath.Join(root, "dist", filepath.FromSlash(name+extension)))
        if err != nil {
          t.Fatal(err)
        }
        outputs[name+extension] = string(text)
      }
    }
    builds = append(builds, outputs)
    for _, expected := range []struct {
      output, text string
      present      bool
    }{
      {"reader.js", "Shop", false},
      {"reader.js", "Again", false},
      {"reader.js", "Level }", false},
      {"reader.js", "level = 3", true},
      {"reader.js", `export { shop } from "./lib/shop.js"`, true},
      {"reader.d.ts", "made: Shop", true},
      {"silent.js", "Shop", false},
      {"silent.js", "Again", false},
      {"silent.js", "level = 3", true},
      {"silent.d.ts", "made: Shop", true},
      {"stripped.js", "./lib/shop.js", true},
      {"stripped.js", "trace(", false},
      {"stripped.d.ts", "steps(): Generator<", true},
      {"stripped.d.ts", "Generator<never", false},
    } {
      if strings.Contains(outputs[expected.output], expected.text) != expected.present {
        t.Errorf("noCheck %s: %s contains %q: %v, want %v\n%s", noCheck, expected.output, expected.text, !expected.present, expected.present, outputs[expected.output])
      }
    }
  }
  if !maps.Equal(builds[0], builds[1]) {
    for name, text := range builds[0] {
      if builds[1][name] != text {
        t.Errorf("%s holds after a check\n%s\nand without one\n%s", name, text, builds[1][name])
      }
    }
  }
}
