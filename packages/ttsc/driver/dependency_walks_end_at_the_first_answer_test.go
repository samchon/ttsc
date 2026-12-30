package driver

import (
  "fmt"
  "path"
  "slices"
  "strings"
  "testing"

  "github.com/microsoft/typescript-go/shim/ast"

  "github.com/samchon/ttsc/packages/ttsc/driver/globalinputs"
)

// TestDependencyWalksEndAtTheFirstAnswer verifies the walk that asks whether a
// moved file reaches a file's program-wide declarations.
//
// The resident lint host asks it at every edit. An answer that gets lost on the
// way out keeps findings the edit made wrong, and a yes for an unrelated file
// checks the whole Program again.
//
//  1. Load modules whose global declaration leads elsewhere in one way each.
//  2. Require a yes where the moved file lies on that way, for a name and for a
//     whole closure, and a no where it is only imported.
//  3. Require a yes for an unresolved name when nobody receives it.
//  4. Narrow with a file the caller's table leaves out, and require the closure.
//
// @evidence contracts/testing.md#behavioral-verification Each row asks the exported walk and the exported list over a loaded Program and its checker.
// @evidence contracts/testing.md#independent-expectations The text of each module states which files its global declaration names.
// @evidence contracts/testing.md#distinguishing-cases Each way out of the walk has its own row, and one row moves a file the module imports for another purpose.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over a project in memory; it starts no host.
func TestDependencyWalksEndAtTheFirstAnswer(t *testing.T) {
  t.Parallel()
  const none = ""
  rows := []struct {
    name, text     string
    moved, reached string
    want           bool
  }{
    {"unrelated import", `import { value } from "./value"; declare global { var answer: number } export const keep = value;`, "value.ts", "value.ts", false},
    {"imported name", `import type { Inner } from "./inner"; declare global { var answer: Inner }`, "inner.ts", none, true},
    {"name passed on", `import type { Renamed } from "./renamed"; declare global { var answer: Renamed }`, "renamed.ts", none, true},
    {"end of the chain", `import type { Renamed } from "./renamed"; declare global { var answer: Renamed }`, "inner.ts", none, true},
    {"starred name", `import type { Shape } from "./barrel"; declare global { var answer: Shape }`, none, "barrel.ts", true},
    {"whole module", `import * as all from "./inner"; declare global { var answer: typeof all }`, none, "inner.ts", true},
    {"dotted alias", `import * as Types from "./barrel"; import Shape = Types.Shape; declare global { var answer: Shape }`, "barrel.ts", none, true},
    {"CommonJS alias", `import { inner } from "./common"; declare global { var answer: typeof inner }`, none, "common.js", true},
    {"import type", `export {}; declare global { var answer: import("./inner").Inner }`, "inner.ts", none, true},
    {"starred import type", `export {}; declare global { var answer: import("./barrel").Shape }`, none, "barrel.ts", true},
    {"inside an import type", `export {}; declare global { var answer: import("./shape").Shape }`, "inner.ts", none, true},
    {"argument of an import type", `export {}; declare global { var answer: import("./box").Box<import("./inner").Inner> }`, "inner.ts", none, true},
    {"unresolved name", `export {}; declare global { var answer: Missing }`, none, none, true},
    {"own alias", `import { value } from "./value"; export = value; export as namespace Own;`, "own-alias.d.ts", none, true},
    {"script export", `export = missing; export as namespace Script;`, none, none, true},
    {"re-exporting script", `export { Inner } from "./inner"; export as namespace Passing;`, none, none, true},
  }
  fileOf := func(name string) string { return strings.ReplaceAll(name, " ", "-") + ".d.ts" }
  root := newMemoryProject(t)
  write := residentFixtureWriter(t, root)
  write("tsconfig.json", `{"compilerOptions":{"strict":true,"allowJs":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler","types":[],"lib":["es5"]},"include":["src"]}`)
  for name, text := range map[string]string{
    "value.ts":    "export const value: number = 1;\n",
    "inner.ts":    "export interface Inner { inner: string }\n",
    "renamed.ts":  "export type { Inner as Renamed } from \"./inner\";\n",
    "shape.ts":    "import type { Inner } from \"./inner\";\nexport interface Shape extends Inner { id: number }\n",
    "barrel.ts":   "export * from \"./shape\";\n",
    "box.ts":      "export interface Box<T> { boxed: T }\n",
    "common.js":   "const { inner } = require(\"./required\");\nexport { inner };\n",
    "required.js": "module.exports = { inner: 1 };\n",
  } {
    write("src/"+name, text)
  }
  // Files of one Program share their globals, so each row declares its own.
  for index, row := range rows {
    write("src/"+fileOf(row.name), strings.ReplaceAll(row.text, "answer", fmt.Sprintf("answer%d", index))+"\n")
  }
  prog, diags, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), ForceNoEmit: true, LinkedPlugins: &[]PluginEntry{}})
  if err != nil || prog == nil || len(diags) != 0 {
    t.Fatalf("load: %v %v", err, diags)
  }
  defer func() { _ = prog.Close() }()
  is := func(name string) func(*ast.SourceFile) bool {
    return func(file *ast.SourceFile) bool { return path.Base(string(file.FileName())) == name }
  }
  for _, row := range rows {
    file := prog.SourceFile(path.Join(root, "src", fileOf(row.name)))
    walk := globalinputs.Dependencies{Checker: prog.Checker, Names: is(row.moved), Closure: is(row.reached)}
    if got := walk.Of(file); got != row.want {
      t.Errorf("%s: %v, want %v", row.name, got, row.want)
    }
  }

  provider := prog.SourceFile(path.Join(root, "src", fileOf("imported name")))
  files := map[string]*ast.SourceFile{"provider": provider, "value": prog.SourceFile(path.Join(root, "src", "value.ts"))}
  got := globalinputs.Narrow([]string{"provider"}, map[string][]string{"provider": {"value"}}, files, prog.Checker)
  if !slices.Equal(got, []string{"provider", "value"}) {
    t.Errorf("a file the table leaves out: %v, want the closure of its provider", got)
  }
}
