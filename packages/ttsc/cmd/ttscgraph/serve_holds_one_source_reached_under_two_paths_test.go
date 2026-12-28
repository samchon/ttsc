package main

import (
  "os"
  "path/filepath"
  "slices"
  "strings"
  "testing"
)

// TestServeHoldsOneSourceReachedUnderTwoPaths verifies a file that the Program
// reaches both directly and through a directory link is one source of the
// graph, in the first generation and after every edit.
//
// The compiler resolves links only for packages, so such a file is two sources
// of the Program. Each used to send its own copy of every declaration, and the
// server refused the whole project (samchon/ttsc#3767).
//
//  1. Name a file as a root and import it through a link. Require one shard, one
//     node of its class and one row of its finding.
//  2. Change a body. Only the two spellings of the file are read again.
//  3. Turn the import into an export, which marks a declaration of the file, and
//     back. Then change the public shape of the file.
//  4. Put the link where the file's own import leads to another module: the two
//     paths no longer have one meaning, and the request says so.
//
// @evidence contracts/testing.md#behavioral-verification A real session answers over a real directory link. Its committed shards are read, and every generation is compared with a complete projection.
// @evidence contracts/testing.md#independent-expectations One file has one class and one wrong assignment, so it has one node and one row. The files each edit reads again follow from who imports what.
// @evidence contracts/testing.md#distinguishing-cases A body, an export through the link, its removal and a public change select the spellings by different rules. The last project differs by the place of the link alone.
// @evidence contracts/testing.md#execution-ownership The session runs in this process over a temporary folder, without a Git command.
func TestServeHoldsOneSourceReachedUnderTwoPaths(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "real", "a.ts")
  shared := func(reference, members string) string {
    return reference + "import { value } from \"../b\";\nexport class Shared { " + members + " }\nexport const wrong: number = \"text\";\n"
  }
  options := `"compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true }`
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{ `+options+`, "files": ["real/a.ts", "main.ts"] }`)
  writeGraphFile(t, filepath.Join(root, "apart.json"), `{ `+options+`, "files": ["real/a.ts", "deep/link/a.ts"] }`)
  writeGraphFile(t, filepath.Join(root, "b.ts"), "export const value = 1;\n")
  writeGraphFile(t, filepath.Join(root, "deep", "b.ts"), "export const value = 2;\n")
  writeGraphFile(t, filepath.Join(root, "main.ts"), "import { Shared } from \"./alias/a\";\nexport const first = new Shared();\n")
  writeGraphFile(t, source, shared("", "run(): number { return value; }"))
  createAuxiliaryDirectoryLink(t, filepath.Join(root, "real"), filepath.Join(root, "alias"))
  createAuxiliaryDirectoryLink(t, filepath.Join(root, "real"), filepath.Join(root, "deep", "link"))

  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  names := map[string]string{}
  for file := range authoredGraphFiles(session.compiler.Program()) {
    names[file] = strings.Join(strings.Split(file, "/")[max(0, strings.Count(file, "/")-1):], "/")
  }
  if len(names) != 4 {
    t.Fatalf("the program holds %v, want the file under two paths beside two others", names)
  }
  for _, step := range []struct {
    name string
    file string
    text string
    // read are the last names of the files extracted for the step.
    read []string
  }{
    {name: "the first generation"},
    {"a body", source, shared("", "run(): number { const one = value; return one; }"), []string{"alias/a.ts", "real/a.ts"}},
    {"an export through the link", filepath.Join(root, "main.ts"), "export { Shared } from \"./alias/a\";\n", []string{"alias/a.ts", "main.ts", "real/a.ts"}},
    {"no export", filepath.Join(root, "main.ts"), "import { Shared } from \"./alias/a\";\nexport const first = new Shared();\n", []string{"alias/a.ts", "main.ts", "real/a.ts"}},
    {"a public change", source, shared("", "run(): string { return String(value); }"), []string{"alias/a.ts", "main.ts", "real/a.ts"}},
  } {
    want := serveModeInitial
    if step.file != "" {
      want = serveModeIncremental
      writeGraphFile(t, step.file, step.text)
    }
    snapshot, mode, _, err := snapshotGraphShardState(session)
    if err != nil || snapshot == nil || mode != want {
      t.Fatalf("%s: snapshot:%v mode:%q error:%v", step.name, snapshot != nil, mode, err)
    }
    if step.read != nil {
      read := []string{}
      for _, file := range session.graphStore.extractedFiles {
        name := names[file]
        if strings.HasSuffix(name, "/main.ts") {
          name = "main.ts"
        }
        read = append(read, name)
      }
      if slices.Sort(read); !slices.Equal(read, step.read) {
        t.Errorf("%s read %v, want %v", step.name, read, step.read)
      }
    }
    sources, nodes, findings := 0, 0, 0
    for _, committed := range session.graphStore.shards {
      if committed.shard.Source != nil && strings.HasSuffix(committed.shard.Source.File, "/a.ts") {
        sources++
      }
      for _, node := range committed.shard.Nodes {
        if node.Name == "Shared" && node.Kind == "class" {
          nodes++
        }
      }
      for _, finding := range committed.shard.Diagnostics {
        if finding.Code == 2322 {
          findings++
        }
      }
    }
    if sources != 1 || nodes != 1 || findings != 1 {
      t.Errorf("%s: the file has %d shards, its class %d nodes and its mistake %d rows", step.name, sources, nodes, findings)
    }
    assertServeShardFactsMatchFullDump(t, session)
  }

  // The reference names no file, so it adds nothing to compare.
  if err := os.WriteFile(source, []byte(shared("/// <reference path=\"./gone.d.ts\" />\n", "run(): number { return value; }")), 0o644); err != nil {
    t.Fatal(err)
  }
  apart, err := newGraphSession(root, "apart.json")
  if err != nil {
    t.Fatal(err)
  }
  defer apart.Close()
  if _, _, _, err := snapshotGraphShardState(apart); err == nil || !strings.HasPrefix(err.Error(), "ttscgraph: source aliases ") {
    t.Fatalf("two meanings of one file gave %v", err)
  }
  if apart.graphStore != nil || apart.pending == nil {
    t.Error("the refused generation was kept, or is not owed")
  }
}
