package linthost

import (
  "os"
  "path/filepath"
  "slices"
  "testing"
)

// TestCheckServeReloadLintsOnlyFilesItAffects verifies a reload keeps the
// type-scoped results its changes cannot reach, and drops them all when the
// compiler options or a program-wide declaration changed (#2130).
//
// Adding or removing one file reloads the Program. The reload erased the
// dependency graph, so every type-scoped rule ran on every file again.
//
//  1. Check a project with an import chain, an unresolved import and an
//     unrelated file.
//  2. Change the project as each case says and send a reload request.
//  3. Require the files the rule ran on and a cold check's reply.
//
// @evidence contracts/testing.md#behavioral-verification Real check-serve reloads run a registered type-scoped rule, which records every file it is asked to check.
// @evidence contracts/testing.md#independent-expectations Each list follows from the fixture's imports and the changed file; the reply is compared with a cold check.
// @evidence contracts/testing.md#distinguishing-cases Files that nothing imports, that resolve, shadow or lose an import, and package fields that are inert, move a module format or move an exports target, contrast with options of the project and of one it references, libraries, a global script that leaves and new global, ambient, augmenting and UMD declarations.
// @evidence contracts/testing.md#execution-ownership In-process resident state over temporary projects; each case closes its state and no native binary starts.
func TestCheckServeReloadLintsOnlyFilesItAffects(t *testing.T) {
  runBesideOthers(t)
  config := func(strict, references string) string {
    return `{"compilerOptions":{"checkers":1,"skipDefaultLibCheck":true,"target":"ES2022","lib":["ES2022"],"module":"NodeNext","moduleResolution":"NodeNext","strict":` + strict + `,"noEmit":true,"types":[],"allowUmdGlobalAccess":true},"include":["src"],"references":[` + references + `]}`
  }
  referenced := func(strict string) string {
    return `{"compilerOptions":{"skipDefaultLibCheck":true,"composite":true,"target":"ES2022","lib":["ES2022"],"module":"NodeNext","moduleResolution":"NodeNext","strict":` + strict + `,"types":[]},"files":["library.ts"]}`
  }
  const reference, second = `{"path":"./referenced"}`, `{"path":"./second"}`
  files := map[string]string{
    "tsconfig.json":            config("false", reference),
    "referenced/tsconfig.json": referenced("false"),
    "referenced/library.ts":    "export const library = 1;\n",
    "package.json":             `{"name":"app","type":"module","imports":{"#pick":"./src/one.ts"}}`,
    "src/leaf.ts":              "export const leaf: number = 1;\n",
    "src/chain.ts":             "export { leaf } from \"./leaf.js\";\n",
    "src/missing.ts":           "import { added } from \"./added.js\";\nexport const missing = added;\n",
    "src/top.ts":               "import { missing } from \"./missing.js\";\nexport const top = missing;\n",
    "src/shadowed.ts":          "import { pick } from \"#pick\";\nexport const shadowed = pick;\n",
    "src/one.ts":               "export const pick: number = 1;\n",
    "src/two.ts":               "export const pick: string = \"2\";\n",
    "src/format/package.json":  `{"type":"module"}`,
    "src/format/formatted.ts":  "export const formatted = 1;\n",
    "src/unrelated.ts":         "export const unrelated = 1;\n",
    "src/gone.d.ts":            "declare var gone: number;\n",
  }
  everything := []string{"chain.ts", "formatted.ts", "gone.d.ts", "leaf.ts", "missing.ts", "one.ts", "shadowed.ts", "top.ts", "two.ts", "unrelated.ts"}
  with := func(names ...string) []string {
    all := append(slices.Clone(everything), names...)
    slices.Sort(all)
    return all
  }
  type change struct{ name, text string }
  for _, c := range []struct {
    name    string
    changes []change
    want    []string
  }{
    {"a file nothing imports", []change{{"src/alone.ts", "export const alone = 1;\n"}}, []string{"alone.ts"}},
    {"a file that resolves an import", []change{{"src/added.ts", "export const added = 1;\n"}}, []string{"added.ts", "missing.ts", "top.ts"}},
    {"a removed module", []change{{"src/leaf.ts", ""}}, []string{"chain.ts"}},
    {"an added file and an edit", []change{{"src/alone.ts", "export const alone = 1;\n"}, {"src/leaf.ts", "export const leaf: string = \"1\";\n"}}, []string{"alone.ts", "chain.ts", "leaf.ts"}},
    {"an inert package field", []change{{"package.json", `{"name":"app","type":"module","imports":{"#pick":"./src/one.ts"},"scripts":{"a":"b"}}`}}, nil},
    {"a moved imports target", []change{{"package.json", `{"name":"app","type":"module","imports":{"#pick":"./src/two.ts"}}`}}, []string{"shadowed.ts"}},
    {"a moved module format", []change{{"src/format/package.json", `{"type":"commonjs"}`}}, []string{"formatted.ts"}},
    {"another option", []change{{"tsconfig.json", config("true", reference)}}, everything},
    {"another option of a referenced project", []change{{"referenced/tsconfig.json", referenced("true")}}, everything},
    {"another referenced project", []change{{"second/tsconfig.json", referenced("false")}, {"second/library.ts", files["referenced/library.ts"]}, {"tsconfig.json", config("false", reference+","+second)}}, everything},
    {"a global script", []change{{"src/script.d.ts", "declare var script: number;\n"}}, with("script.d.ts")},
    {"a global augmentation", []change{{"src/global.ts", "export {};\ndeclare global { var extra: number; }\n"}}, with("global.ts")},
    {"a module augmentation", []change{{"src/augment.ts", "import \"./leaf.js\";\ndeclare module \"./leaf.js\" { interface Extra { extra: number } }\n"}}, with("augment.ts")},
    {"an ambient module", []change{{"src/ambient.ts", "declare module \"ambient\" { const value: number; }\n"}}, with("ambient.ts")},
    {"a UMD declaration", []change{{"src/umd.d.ts", "export as namespace Api;\nexport const value: number;\n"}}, with("umd.d.ts")},
    {"a library reference", []change{{"src/library.ts", "/// <reference lib=\"dom\" />\nexport const library = 1;\n"}}, with("library.ts")},
    {"a removed unrelated file", []change{{"src/unrelated.ts", ""}}, nil},
    {"a removed global script", []change{{"src/gone.d.ts", ""}}, slices.DeleteFunc(slices.Clone(everything), func(name string) bool { return name == "gone.d.ts" })},
  } {
    t.Run(c.name, func(t *testing.T) {
      t.Parallel()
      root := t.TempDir()
      for name, text := range files {
        writeFile(t, filepath.Join(root, filepath.FromSlash(name)), text)
      }
      resident := newResidentLint(t, root)
      if got := resident.cycle("load", serveCheckRequest{}); !slices.Equal(got, everything) {
        t.Fatalf("load ran on %v, want %v", got, everything)
      }
      var changed []string
      for _, change := range c.changes {
        path := filepath.Join(root, filepath.FromSlash(change.name))
        changed = append(changed, path)
        if change.text == "" {
          if err := os.Remove(path); err != nil {
            t.Fatal(err)
          }
          continue
        }
        writeFile(t, path, change.text)
      }
      if got := resident.cycle("reload", serveCheckRequest{Invalidate: true, Changed: changed}); !slices.Equal(got, c.want) {
        t.Fatalf("reload ran on %v, want %v", got, c.want)
      }
      if got := resident.cycle("second reload", serveCheckRequest{Invalidate: true}); len(got) != 0 {
        t.Fatalf("an unchanged reload ran on %v", got)
      }
    })
  }
}
