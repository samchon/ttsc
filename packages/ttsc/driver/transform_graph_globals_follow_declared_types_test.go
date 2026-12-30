package driver

import (
  "slices"
  "testing"
)

// TestTransformGraphGlobalsFollowDeclaredTypes verifies graph.globals lists the
// files a global declaration's type comes from, and no other import of its file.
//
// Every module without complete dependencies takes these files as inputs. One
// listed for nothing reloads each served module at every edit, and one left out
// keeps output that an edit made wrong.
//
//  1. Load one project per declaration form beside a helper the global never uses.
//  2. Require the exact list for a written, aliased, re-exported, inherited,
//     merged and UMD type, and for one of the library.
//  3. Require every file that passes a dotted or CommonJS name on.
//  4. Require the whole import closure where the type is inferred, also from the
//     assignments of a class, or unresolved, comes from JavaScript or names a
//     whole module, and where every file of it is a declaration file.
//
// @evidence contracts/testing.md#behavioral-verification Each case loads a real Program and reads the published list of NewTransformGraph.
// @evidence contracts/testing.md#independent-expectations Each expected list names the authored files that the declaration's text leads to.
// @evidence contracts/testing.md#distinguishing-cases The helper every project imports separates a declared dependency from a mere import, and the re-export chain separates direct names from the files between.
// @evidence contracts/testing.md#execution-ownership In-package Go unit over projects in memory. It starts no host.
func TestTransformGraphGlobalsFollowDeclaredTypes(t *testing.T) {
  t.Parallel()
  shared := map[string]string{
    "helper.ts":     "export const helper = (): number => 1;\n",
    "value.ts":      "import { helper } from \"./helper\";\nexport const value: number = helper();\n",
    "legacy.js":     "import { helper } from \"./helper\";\nexport const legacy = 1;\nexport const use = helper;\n",
    "declared.d.ts": "export interface Declared { own: number }\n",
    "shape.ts":      "import { helper } from \"./helper\";\nimport type { Inner } from \"./inner\";\nexport interface Shape extends Inner { id: number }\nexport const use = helper;\n",
    "inner.ts":      "export interface Inner { inner: string }\n",
    "barrel.ts":     "export * from \"./shape\";\n",
    "box.ts":        "export interface Box<T> { boxed: T }\n",
    "guess.ts":      "import { helper } from \"./helper\";\nexport const guess = helper();\n",
    "augment.ts":    "import type { Inner } from \"./inner\";\nimport { helper } from \"./helper\";\ndeclare global { interface Shared { inner: Inner } }\nexport const augment = helper;\n",
    "space.ts":      "import { helper } from \"./helper\";\nexport namespace Space { export interface Own { own: number } }\nexport const use = helper;\n",
    "assigned.ts":   "import { helper } from \"./helper\";\ninterface Own { own: number }\nexport default Own;\nexport const use = helper;\n",
    "dotted.ts":     "import * as Types from \"./barrel\";\nexport default Types.Shape;\n",
    "common.js":     "const { inner } = require(\"./required\");\nexport { inner };\n",
    "required.js":   "module.exports = require(\"./origin\");\n",
    "origin.js":     "module.exports = { inner: 1 };\n",
    "left.ts":       "export { Circular } from \"./right\";\n",
    "right.ts":      "export { Circular } from \"./left\";\n",
    "ambient.d.ts":  "declare module \"ambient\" { export interface Own { own: number } }\n",
  }
  cases := []struct {
    name, file, text string
    want             []string
  }{
    {"intrinsic", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: number | undefined }\nglobalThis.answer = value;\n", []string{"global.ts"}},
    {"written type", "global.ts", "import type { Shape } from \"./shape\";\nimport { value } from \"./value\";\ndeclare global { var answer: Shape }\nexport const keep = value;\n", []string{"global.ts", "inner.ts", "shape.ts"}},
    {"re-exported alias", "global.ts", "import type { Shape as Renamed } from \"./barrel\";\ndeclare global { var answer: Renamed[] }\n", []string{"barrel.ts", "global.ts", "helper.ts", "inner.ts", "shape.ts"}},
    {"inherited interface", "global.ts", "import type { Inner } from \"./inner\";\nimport { value } from \"./value\";\ndeclare global { interface Answer extends Inner { own: number } }\nexport const keep = value;\n", []string{"global.ts", "inner.ts"}},
    {"import type", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: import(\"./inner\").Inner }\nexport const keep = value;\n", []string{"global.ts", "inner.ts"}},
    {"re-exported import type", "global.ts", "export {};\ndeclare global { var answer: import(\"./barrel\").Shape }\n", []string{"barrel.ts", "global.ts", "helper.ts", "inner.ts", "shape.ts"}},
    {"import type argument", "global.ts", "export {};\ndeclare global { var answer: import(\"./box\").Box<import(\"./inner\").Inner> }\n", []string{"box.ts", "global.ts", "inner.ts"}},
    {"body behind a written return type", "global.ts", "declare function make(value: () => number): { new (): object };\nclass Answer extends make((): number => (null as unknown as import(\"./inner\").Inner).inner.length) {}\n", []string{"global.ts"}},
    {"written typeof", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: typeof value }\n", []string{"global.ts", "value.ts"}},
    {"inferred typeof", "global.ts", "import { guess } from \"./guess\";\ndeclare global { var answer: typeof guess }\n", []string{"global.ts", "guess.ts", "helper.ts"}},
    {"unresolved name", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: Missing }\nexport const keep = value;\n", []string{"global.ts", "helper.ts", "value.ts"}},
    {"merged global", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: Shared }\nexport const keep = value;\n", []string{"augment.ts", "global.ts", "inner.ts"}},
    {"UMD export", "global.d.ts", "import { Inner } from \"./inner\";\nimport { value } from \"./value\";\nexport declare const answer: Inner;\nexport as namespace Answer;\n", []string{"global.d.ts", "inner.ts"}},
    {"UMD export assignment", "global.d.ts", "import { value } from \"./value\";\nexport = value;\nexport as namespace Answer;\n", []string{"global.d.ts", "value.ts"}},
    {"written return type", "global.ts", "/// <reference path=\"./helper.ts\" />\nfunction answer(): number { return 1; }\n", []string{"global.ts"}},
    {"inferred return type", "global.ts", "/// <reference path=\"./helper.ts\" />\nfunction answer() { return 1; }\n", []string{"global.ts", "helper.ts"}},
    {"literal initializer", "global.ts", "/// <reference path=\"./helper.ts\" />\nvar answer = 1;\n", []string{"global.ts"}},
    {"computed initializer", "global.ts", "/// <reference path=\"./helper.ts\" />\nvar answer = Number(\"1\");\n", []string{"global.ts", "helper.ts"}},
    {"property a constructor assigns", "global.ts", "import { guess } from \"./guess\";\nclass Holder { value; constructor() { this.value = guess; } }\ndeclare global { var answer: Holder }\n", []string{"global.ts", "guess.ts", "helper.ts"}},
    {"property a static block assigns", "global.ts", "import { guess } from \"./guess\";\nclass Holder { static value; static { this.value = guess; } }\ndeclare global { var answer: typeof Holder }\n", []string{"global.ts", "guess.ts", "helper.ts"}},
    {"static property beside a constructor", "global.ts", "import { value } from \"./value\";\nclass Holder { static own; constructor() { value.toFixed(); } }\ndeclare global { var answer: typeof Holder }\n", []string{"global.ts"}},
    {"property nothing assigns", "global.ts", "import { value } from \"./value\";\nclass Holder { own; static { value.toFixed(); } }\ndeclare global { var answer: Holder }\n", []string{"global.ts"}},
    {"namespace alias", "global.ts", "import { value } from \"./value\";\ndeclare namespace Types { export interface Own { own: number } }\nimport Own = Types.Own;\ndeclare global { var answer: Own }\nexport const keep = value;\n", []string{"global.ts"}},
    {"whole import type", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: typeof import(\"./inner\") }\nexport const keep = value;\n", []string{"global.ts", "helper.ts", "inner.ts", "value.ts"}},
    {"JavaScript declaration", "global.ts", "import { legacy } from \"./legacy\";\ndeclare global { var answer: typeof legacy }\n", []string{"global.ts", "helper.ts", "legacy.js"}},
    {"tuple label", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: [first: number] }\nexport const keep = value;\n", []string{"global.ts"}},
    {"annotated initializer", "global.ts", "var answer: number = (null as unknown as import(\"./inner\").Inner).inner.length;\n", []string{"global.ts"}},
    {"module augmentation beside a global", "global.ts", "import type { Inner } from \"./inner\";\nimport { value } from \"./value\";\ndeclare global { var answer: number }\ndeclare module \"./value\" { interface Extra { inner: Inner } }\nexport const keep = value;\n", []string{"global.ts", "inner.ts"}},
    {"type predicate", "global.ts", "import type { Inner } from \"./inner\";\nimport { value } from \"./value\";\ndeclare global { function holds(value: unknown): value is Inner; function must(value: unknown): asserts value }\nexport const keep = value;\n", []string{"global.ts", "inner.ts"}},
    {"library type", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: Date }\nexport const keep = value;\n", []string{"global.ts"}},
    {"destructured value", "global.ts", "/// <reference path=\"./helper.ts\" />\nvar { length } = \"text\";\n", []string{"global.ts", "helper.ts"}},
    {"UMD re-export", "global.d.ts", "import { value } from \"./value\";\nexport { Inner } from \"./inner\";\nexport as namespace Answer;\n", []string{"global.d.ts", "helper.ts", "inner.ts", "value.ts"}},
    {"UMD export of an expression", "global.d.ts", "import { value } from \"./value\";\nexport default value.toFixed();\nexport as namespace Answer;\n", []string{"global.d.ts", "helper.ts", "value.ts"}},
    {"export list of a namespace", "global.ts", "import { value } from \"./value\";\ndeclare global { namespace Own { interface Kept { own: number } export { Kept } } }\nexport const keep = value;\n", []string{"global.ts", "helper.ts", "value.ts"}},
    {"ambient module that exports an expression", "global.ts", "/// <reference path=\"./helper.ts\" />\ndeclare var answer: number;\ndeclare module \"virtual\" { const kept: import(\"./inner\").Inner; export = kept.inner.length; }\n", []string{"global.ts", "helper.ts", "inner.ts"}},
    {"import type of a nested name", "global.ts", "export {};\ndeclare global { var answer: import(\"./space\").Space.Own }\n", []string{"global.ts", "space.ts"}},
    {"import type of a missing name", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: import(\"./inner\").Missing }\nexport const keep = value;\n", []string{"global.ts", "helper.ts", "inner.ts", "value.ts"}},
    {"import type of a missing module", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: import(\"./missing\").Own }\nexport const keep = value;\n", []string{"global.ts", "helper.ts", "value.ts"}},
    {"import type of no module", "global.ts", "import { value } from \"./value\";\ndeclare global { var answer: import(number).Own }\nexport const keep = value;\n", []string{"global.ts", "helper.ts", "value.ts"}},
    {"alias of a missing name", "global.ts", "import { Missing } from \"./inner\";\nimport { value } from \"./value\";\ndeclare global { var answer: Missing }\nexport const keep = value;\n", []string{"global.ts", "helper.ts", "inner.ts", "value.ts"}},
    {"alias of an ambient module", "global.ts", "/// <reference path=\"./ambient.d.ts\" />\nimport type { Own } from \"ambient\";\nimport { value } from \"./value\";\ndeclare global { var answer: Own }\nexport const keep = value;\n", []string{"ambient.d.ts", "global.ts", "helper.ts", "value.ts"}},
    {"alias of itself", "global.ts", "import type { Circular } from \"./left\";\nimport { value } from \"./value\";\ndeclare global { var answer: Circular }\nexport const keep = value;\n", []string{"global.ts", "helper.ts", "left.ts", "right.ts", "value.ts"}},
    {"required module", "global.ts", "import inner = require(\"./inner\");\nimport { value } from \"./value\";\ndeclare global { var answer: inner.Inner }\nexport const keep = value;\n", []string{"global.ts", "inner.ts"}},
    {"default export of a name", "global.ts", "import type Own from \"./assigned\";\ndeclare global { var answer: Own }\n", []string{"assigned.ts", "global.ts"}},
    {"default export of a dotted name", "global.ts", "import type Shape from \"./dotted\";\ndeclare global { var answer: Shape }\n", []string{"barrel.ts", "dotted.ts", "global.ts", "helper.ts", "inner.ts", "shape.ts"}},
    {"alias of a dotted name", "global.ts", "import * as Types from \"./barrel\";\nimport Shape = Types.Shape;\ndeclare global { var answer: Shape }\n", []string{"barrel.ts", "global.ts", "helper.ts", "inner.ts", "shape.ts"}},
    {"CommonJS chain", "global.ts", "import { inner } from \"./common\";\ndeclare global { var answer: typeof inner }\n", []string{"common.js", "global.ts", "origin.js", "required.js"}},
    {"declaration files alone", "global.d.ts", "import { Declared } from \"./declared\";\ndeclare global { var answer: number }\n", []string{"declared.d.ts", "global.d.ts"}},
  }
  for _, c := range cases {
    t.Run(c.name, func(t *testing.T) {
      root := newMemoryProject(t)
      write := residentFixtureWriter(t, root)
      write("tsconfig.json", `{"compilerOptions":{"strict":true,"allowJs":true,"target":"ES2022","module":"esnext","moduleResolution":"bundler","types":[],"lib":["es5"],"skipDefaultLibCheck":true},"files":["src/`+c.file+`","src/extra.ts"]}`)
      for name, text := range shared {
        write("src/"+name, text)
      }
      extra := "export {};\n"
      if slices.Contains(c.want, "augment.ts") {
        extra = "import \"./augment\";\n"
      }
      write("src/extra.ts", extra)
      write("src/"+c.file, c.text)
      prog, diags, err := LoadProgram(root, "tsconfig.json", LoadProgramOptions{FS: residentDisk(root), ForceNoEmit: true, LinkedPlugins: &[]PluginEntry{}})
      if err != nil || prog == nil || len(diags) != 0 {
        t.Fatalf("load: %v %v", err, diags)
      }
      defer func() { _ = prog.Close() }()
      want := make([]string, 0, len(c.want))
      for _, name := range c.want {
        want = append(want, "src/"+name)
      }
      if got := NewTransformGraph(prog, root).Globals; !slices.Equal(got, want) {
        t.Fatalf("globals %v, want %v", got, want)
      }
    })
  }
}
