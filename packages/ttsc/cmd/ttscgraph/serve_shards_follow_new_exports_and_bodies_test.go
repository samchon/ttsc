package main

import (
  "path"
  "path/filepath"
  "slices"
  "testing"
)

// TestServeShardsFollowNewExportsAndBodies verifies an edit replaces the
// declarations that another file starts to export or to implement.
//
// Both facts are written on the declaration, whose own file nobody edited. A
// closure of the edited file alone would leave the older mark in place.
//
//  1. Turn an import into an export of the same module.
//  2. Assign a body to the method of another file, change that body, and then
//     edit the file of the method.
//  3. After each edit, compare the files read again with the authored relation,
//     and the facts with a complete projection. A second pair of files with the
//     same relation is never read.
//
// @evidence contracts/testing.md#behavioral-verification A real session answers four edits, and its extracted files and committed shards are read.
// @evidence contracts/testing.md#independent-expectations The files of each edit follow from the authored exports and assignments. The facts are compared with a projection that uses no store.
// @evidence contracts/testing.md#distinguishing-cases The relation is new, standing, and approached from its other end. The untouched pair has the same shape, so a closure that takes every implementation is seen.
// @evidence contracts/testing.md#execution-ownership The session runs in this process over a temporary folder, without a Git command.
func TestServeShardsFollowNewExportsAndBodies(t *testing.T) {
  root := t.TempDir()
  file := func(name string) string { return filepath.Join(root, "src", name+".ts") }
  install := func(service, body string) string {
    return "import { Service } from \"./" + service + "\";\nexport function helper(): void {}\nexport function install(value: Service): void { " + body + " }\n"
  }
  assigned := "value.run = (): void => { helper(); };"
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true },
  "include": ["src"]
}`)
  writeGraphFile(t, file("target"), "export const target = 1;\n")
  writeGraphFile(t, file("index"), "import { target } from \"./target\";\nexport const own = target;\n")
  for _, service := range []string{"service", "other"} {
    writeGraphFile(t, file(service), "export class Service { run(): void {} }\n")
  }
  writeGraphFile(t, file("install"), install("service", "void value;"))
  writeGraphFile(t, file("installOther"), install("other", assigned))

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if _, _, _, err := snapshotGraphShardState(session); err != nil {
    t.Fatal(err)
  }
  for _, step := range []struct {
    name string
    file string
    text string
    read []string
  }{
    {"a new export", "index", "export { target } from \"./target\";\n", []string{"index.ts", "target.ts"}},
    {"a new body", "install", install("service", assigned), []string{"install.ts", "service.ts"}},
    {"another body", "install", install("service", "value.run = (): void => { void 0; };"), []string{"install.ts", "service.ts"}},
    {"an edit of the method's file", "service", "export class Service { run(): void { void 0; } }\n", []string{"install.ts", "service.ts"}},
  } {
    writeGraphFile(t, file(step.file), step.text)
    if snapshot, mode, _, err := snapshotGraphShardState(session); err != nil || snapshot == nil || mode != serveModeIncremental {
      t.Fatalf("%s: snapshot:%v mode:%q error:%v", step.name, snapshot != nil, mode, err)
    }
    read := []string{}
    for _, file := range session.graphStore.extractedFiles {
      read = append(read, path.Base(file))
    }
    if !slices.Equal(read, step.read) {
      t.Errorf("%s read %v, want %v", step.name, read, step.read)
    }
    assertServeShardFactsMatchFullDump(t, session)
  }
}
