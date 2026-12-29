package compiler_test

import (
  "strings"
  "testing"

  . "github.com/microsoft/TypeScript/tsc/shim/compiler"
)

// TestResidentCompilationNamesSourcesAsTheDiskStoresThem verifies that the
// resident compile loads again exactly when a load would name a source
// otherwise (samchon/ttsc#3709).
//
// Where the disk ignores the letter case, the old name of a renamed source still
// finds the same text. Windows resolves a path to its stored name and macOS
// repeats the asked letter case, so the host cannot take the stored name from
// there. A name from "files" or from an import may differ from the disk for
// good, and a load for each save of such a source would find nothing new.
//
//  1. Load a project on a disk that ignores the letter case. Realpath answers
//     with the stored name, and then with the asked one.
//  2. Report a source that was only saved. Require the Program to stay, whatever
//     spelled its name.
//  3. Rename a source or a folder in letter case alone and report the former
//     name of one source below it. Require a load where the selection, a
//     referenced project, a type package or a link's target gives another name.
//  4. Compare the answer and the file list with a new tsc process each time.
//
// @evidence contracts/testing.md#behavioral-verification ResidentCompilation answers membership and compiles the reported change over a real Program.
// @evidence contracts/testing.md#independent-expectations Upstream's own command on a copy of the disk lists the file names. The authored rename says whether they moved.
// @evidence contracts/testing.md#distinguishing-cases Each place a load takes a stored name from has a rename, and each spelling that a load repeats has a save or a rename that moves nothing. A link's target moves only where Realpath corrects the letter case.
// @evidence contracts/testing.md#execution-ownership A private memory disk supplies the names, the case policy and both kinds of Realpath on every system. No process starts.
func TestResidentCompilationNamesSourcesAsTheDiskStoresThem(t *testing.T) {
  const (
    always = iota
    never
    corrected
  )
  const text = "export const value: number = 1;\n"
  config := func(rest string) string {
    return `{"compilerOptions":{"noLib":true,"strict":true,"module":"esnext","moduleResolution":"bundler","forceConsistentCasingInFileNames":false,` + rest + `}`
  }
  selected := config(`"types":[]},"include":["src"]`)
  links := map[string]string{"/project/node_modules/linked": "/project/packages/linked"}
  linked := map[string]string{
    "/project/tsconfig.json":                selected,
    "/project/src/a.ts":                     "export * from \"linked\";\n",
    "/project/packages/linked/package.json": `{"name":"linked","types":"./main.d.ts"}`,
    "/project/packages/linked/main.d.ts":    "export * from \"./part\";\n",
    "/project/packages/linked/part.d.ts":    "export declare const value: number;\n",
  }
  imported := map[string]string{
    "/project/tsconfig.json": config(`"types":[]},"files":["src/library.d.ts","src/a.ts"]`),
    "/project/src/a.ts":      "export * from \"./Item\";\n",
    "/project/src/item.ts":   text,
  }
  for _, row := range []struct {
    name  string
    files map[string]string
    links map[string]string
    // from is a stored name, or that of a folder, and to is what it becomes.
    from, to string
    report   string
    loads    int
  }{
    {name: "a saved file", files: map[string]string{
      "/project/tsconfig.json": selected, "/project/src/group/item.ts": text,
    }, report: "/project/src/group/item.ts", loads: never},
    {name: "a renamed file", files: map[string]string{
      "/project/tsconfig.json": selected, "/project/src/group/item.ts": text,
    }, from: "/project/src/group/item.ts", to: "/project/src/group/Item.ts", report: "/project/src/group/item.ts", loads: always},
    {name: "a renamed folder", files: map[string]string{
      "/project/tsconfig.json": selected, "/project/src/group/item.ts": text,
    }, from: "/project/src/group", to: "/project/src/Group", report: "/project/src/group/item.ts", loads: always},
    {name: "a name from a list", files: map[string]string{
      "/project/tsconfig.json": config(`"types":[]},"files":["src/library.d.ts","src/Item.ts"]`), "/project/src/item.ts": text,
    }, report: "/project/src/item.ts", loads: never},
    {name: "a file renamed below a name from a list", files: map[string]string{
      "/project/tsconfig.json": config(`"types":[]},"files":["src/library.d.ts","src/Item.ts"]`), "/project/src/item.ts": text,
    }, from: "/project/src/item.ts", to: "/project/src/iTem.ts", report: "/project/src/item.ts", loads: never},
    {name: "a name from an import alone", files: imported, report: "/project/src/item.ts", loads: never},
    {name: "a file renamed below a name from an import alone", files: imported,
      from: "/project/src/item.ts", to: "/project/src/iTem.ts", report: "/project/src/item.ts", loads: never},
    {name: "a selected file under the name of its import", files: map[string]string{
      "/project/tsconfig.json": selected, "/project/src/a.ts": "export * from \"./Item\";\n", "/project/src/item.ts": text,
    }, report: "/project/src/item.ts", loads: never},
    {name: "a selected file renamed to the name of its import", files: map[string]string{
      "/project/tsconfig.json": selected, "/project/src/a.ts": "export * from \"./Item\";\n", "/project/src/item.ts": text,
    }, from: "/project/src/item.ts", to: "/project/src/Item.ts", report: "/project/src/item.ts", loads: always},
    {name: "an import below the renamed folder of a selected file", files: map[string]string{
      "/project/tsconfig.json":     config(`"types":[]},"include":["src"],"exclude":["src/group/part.ts"]`),
      "/project/src/group/item.ts": "export * from \"./part\";\n", "/project/src/group/part.ts": text,
    }, from: "/project/src/group", to: "/project/src/Group", report: "/project/src/group/part.ts", loads: always},
    {name: "a saved target of a link", files: linked, links: links, report: "/project/packages/linked/main.d.ts", loads: never},
    {name: "a renamed target of a link", files: linked, links: links,
      from: "/project/packages/linked/main.d.ts", to: "/project/packages/linked/Main.d.ts", report: "/project/packages/linked/main.d.ts", loads: corrected},
    {name: "a renamed target of a linked type package", files: map[string]string{
      "/project/tsconfig.json": selected, "/project/src/a.ts": "/// <reference types=\"linked\" />\nexport {};\n",
      "/project/packages/linked/index.d.ts": "declare const linked: number;\n",
    }, links: map[string]string{"/project/node_modules/@types/linked": "/project/packages/linked"},
      from: "/project/packages/linked", to: "/project/packages/Linked", report: "/project/packages/linked/index.d.ts", loads: corrected},
    {name: "a file beside the target in its renamed folder", files: linked, links: links,
      from: "/project/packages/linked", to: "/project/packages/Linked", report: "/project/packages/linked/part.d.ts", loads: corrected},
    {name: "a renamed file beside the target of a link", files: linked, links: links,
      from: "/project/packages/linked/part.d.ts", to: "/project/packages/linked/Part.d.ts", report: "/project/packages/linked/part.d.ts", loads: never},
    {name: "a renamed type package", files: map[string]string{
      "/project/tsconfig.json": config(`"types":["*"]},"include":["src"]`), "/project/src/a.ts": text,
      "/project/node_modules/@types/ambient/index.d.ts": "declare const ambient: number;\n",
    }, from: "/project/node_modules/@types/ambient", to: "/project/node_modules/@types/Ambient",
      report: "/project/node_modules/@types/ambient/index.d.ts", loads: always},
    {name: "a renamed output of a referenced project", files: map[string]string{
      "/project/tsconfig.json":   config(`"types":[]},"include":["src"],"references":[{"path":"../upstream"}]`),
      "/project/src/a.ts":        "export * from \"../../upstream/src/item\";\n",
      "/upstream/tsconfig.json":  config(`"types":[],"composite":true,"rootDir":"src","outDir":"dist"},"include":["src"]`),
      "/upstream/src/item.ts":    text,
      "/upstream/dist/item.d.ts": "export declare const value: number;\n",
    }, from: "item", to: "Item", report: "/upstream/dist/item.d.ts", loads: always},
  } {
    for _, repeats := range []bool{false, true} {
      project := newResidentProject(t, []string{"--noEmit"})
      project.disk.folds, project.disk.repeats, project.disk.links = true, repeats, row.links
      for name, text := range row.files {
        project.disk.write(name, text)
      }
      name := row.name
      if repeats {
        name += ", with a Realpath that repeats the asked name"
      }
      project.compile(name+", first", ResidentChange{})
      if member, same := project.host.Holds(row.report); !member || !same {
        t.Fatalf("%s: before any change: member=%t same=%t", name, member, same)
      }
      if row.from != "" {
        for file, held := range row.files {
          if renamed := strings.Replace(file, row.from, row.to, 1); renamed != file {
            delete(project.disk.files, file)
            project.disk.write(renamed, held)
          }
        }
      }
      moves := row.loads == always || row.loads == corrected && !repeats
      if member, same := project.host.Holds(row.report); !member || same == moves {
        t.Errorf("%s: the host holds %s as it was: %t, want %t", name, row.report, same, !moves)
      }
      result := project.compile(name, ResidentChange{Complete: true, Paths: []string{row.report}})
      if result.Loaded != moves {
        t.Errorf("%s: loaded again: %t, want %t", name, result.Loaded, moves)
      }
      if member, same := project.host.Holds(row.report); !member || !same {
        t.Errorf("%s: after the compile: member=%t same=%t", name, member, same)
      }
    }
  }
}
