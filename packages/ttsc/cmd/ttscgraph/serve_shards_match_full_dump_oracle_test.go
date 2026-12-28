package main

import (
  "encoding/json"
  "maps"
  "os"
  "path/filepath"
  "reflect"
  "slices"
  "sort"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/driver"
  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeShardsMatchFullDumpOracle proves every generation of a resident
// session holds exactly the facts the complete builder produces. This keeps
// shard ownership and base-node reuse as an optimization boundary, never a
// second semantic contract.
//
//  1. Load Base, Impl, a consumer and the user of a linked package, then publish
//     an initial shard generation.
//  2. Change a private implementation body, which now cites a published document,
//     and publish incrementally. Compare both with a full projection of the same
//     session.
//  3. Edit a module augmentation and a global script whose readers import
//     neither, and empty the script. A body edit of the script
//     extracts that file alone. Replace the private object and class behind an
//     unmoved public shape. Write a syntax error and repair it, add a file, remove and restore the
//     linked package's folder, delete the file and change a compiler option.
//     Compare each with a session opened afterwards.
//  4. After every step, and in a one-shot dump, look for the two findings of files
//     no step edits: a missing global type and a wrong assignment.
//
// @evidence contracts/testing.md#behavioral-verification The committed shards' node, edge and diagnostic rows must equal a full projection of the same session, and after each structural change the full projection of a session that never saw the earlier states. A complete shard projection over the store must also find nothing to send and build equal indexes.
// @evidence contracts/testing.md#independent-expectations The oracle is differential. The projection of the same session shares its compiler; the later session shares only the disk, so it exposes a stale Program too. Neither can detect a defect of the shared checker or extraction. The linked declaration's node count is a literal: one, and none while its folder is gone. TS2318 follows from the selected lib, TS2322 from the authored assignment, and tsc reports neither beside a syntax error.
// @evidence contracts/testing.md#distinguishing-cases An initial generation, a body edit, edits that reach files without an import, private declarations that move while the declaration output stays equal, a syntax error and its repair, an added and a deleted root, a package folder that goes and returns behind an unmoved link, and a reloaded configuration are separate stages of one session. A variable declared twice holds two object literals, and every edge of the second needs a node in its shard.
// @evidence contracts/testing.md#execution-ownership TestServeShardsMatchFullDumpOracle is a Go source-unit entry. snapshotGraphShardState calls the actual prepareShardSnapshot transaction and completes each prepared projection, including fallback, with explicit empty ignore membership. The owning operations stay in this test process, without installing a consumer or building or starting a native product binary. The separate worktree E2E owns real Git acquisition.
func TestServeShardsMatchFullDumpOracle(t *testing.T) {
  root := t.TempDir()
  config := `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "strict": true },
  "include": ["src"]
}`
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), config)
  writeGraphFile(t, filepath.Join(root, "packages", "dep", "package.json"), `{ "name": "dep", "version": "1.0.0", "main": "index.ts" }`)
  writeGraphFile(t, filepath.Join(root, "packages", "dep", "index.ts"), "export function dependencyValue(): number { return 1; }\n")
  if err := os.Mkdir(filepath.Join(root, "node_modules"), 0o755); err != nil {
    t.Fatal(err)
  }
  createAuxiliaryDirectoryLink(t, filepath.Join(root, "packages", "dep"), filepath.Join(root, "node_modules", "dep"))
  writeGraphFile(t, filepath.Join(root, "src", "linked.ts"), "import { dependencyValue } from 'dep';\nexport function useLinked(): number { return dependencyValue(); }\n")
  writeGraphFile(t, filepath.Join(root, "src", "base.ts"), "export interface Base { run(): void; }\n")
  writeGraphFile(t, filepath.Join(root, "src", "impl.ts"), "import { Base } from './base';\nexport class Impl implements Base { run(): void {} }\n")
  writeGraphFile(t, filepath.Join(root, "src", "consumer.ts"), "import { Impl } from './impl';\nexport function consume(): void { new Impl().run(); }\n")

  // Neither reader imports the file that decides what it reads. The compiler
  // names an augmentation as a reference of whoever imports the augmented
  // module, but not of one that imports what this module exports again.
  augmentation := func(extra string) string {
    return "import { One, Two } from './model';\ndeclare module './barrel' { interface Model { extra: " + extra + " } }\n"
  }
  script := func(result, body string) string {
    return "class GlobalOne { mark = 1; }\nclass GlobalTwo { mark = 2; }\nfunction pickGlobal(): " + result + " { " + body + " }\n"
  }
  augment := filepath.Join(root, "src", "augment.ts")
  global := filepath.Join(root, "src", "global.ts")
  writeGraphFile(t, filepath.Join(root, "src", "model.ts"), "export class One { mark = 1; }\nexport class Two { mark = 2; }\nexport interface Model { id: number }\n")
  writeGraphFile(t, filepath.Join(root, "src", "barrel.ts"), "export * from './model';\n")
  writeGraphFile(t, augment, augmentation("One"))
  writeGraphFile(t, filepath.Join(root, "src", "modelReader.ts"), "import { Model } from './model';\nexport function read(model: Model): number { return model.extra.mark; }\n")
  writeGraphFile(t, global, script("GlobalOne", "return new GlobalOne();"))
  writeGraphFile(t, filepath.Join(root, "src", "globalReader.ts"), "export const globalMark = pickGlobal().mark;\n")

  // The second declaration names no member of the variable, and its members
  // still have facts (samchon/ttsc#4011).
  writeGraphFile(t, filepath.Join(root, "src", "repeated.ts"), "import { useLinked } from './linked';\nvar api = { open: () => useLinked() };\nvar api = { close: () => useLinked() };\nexport { api };\n")

  // The public shape of this file prints the members of what each export
  // returns, and never says which private declaration they belong to. Only the
  // element of an array leads to the class.
  private := filepath.Join(root, "src", "private.ts")
  hidden := func(object, class, returned, body string) string {
    return "const " + object + " = { run(): number { " + body + " } };\n" +
      "const second = { run(): number { return 2; } };\n" +
      "const " + class + " = class { go(): number { return 3; } };\n" +
      "interface Holder { held: ReturnType<typeof pick> }\n" +
      "function pick() { return " + returned + "; }\n" +
      "export function make() { return [pick()]; }\n" +
      "export function build() { return [new " + class + "()]; }\n" +
      "export type Held = Holder;\n"
  }
  writeGraphFile(t, private, hidden("first", "Hidden", "first", "return 1;"))
  writeGraphFile(t, filepath.Join(root, "src", "privateReader.ts"), "import { build, make } from './private';\nexport function readPrivate(): number { return make()[0]!.run() + build()[0]!.go(); }\n")
  writeGraphFile(t, filepath.Join(root, "src", "heldReader.ts"), "import type { Held } from './private';\nexport function readHeld(value: Held): number { return value.held.run(); }\n")

  // The selected lib has no IterableIterator. Whoever first needs the type of
  // the call reports that without a file, and the graph needs it too.
  writeGraphFile(t, filepath.Join(root, "src", "lazy.ts"), "function* numbers() { yield 1; }\nexport const first = numbers().next();\n")
  writeGraphFile(t, filepath.Join(root, "src", "wrong.ts"), "export const wrong: number = 'text';\n")
  // Neither file is ever edited. Their findings stand unless a syntax error
  // withholds them.
  requireStandingFindings := func(name string, diagnostics []graph.Diagnostic, withheld bool) {
    t.Helper()
    global := slices.ContainsFunc(diagnostics, func(diagnostic graph.Diagnostic) bool {
      return diagnostic.File == "" && diagnostic.Code == 2318
    })
    assignment := slices.ContainsFunc(diagnostics, func(diagnostic graph.Diagnostic) bool {
      return strings.HasSuffix(diagnostic.File, "src/wrong.ts") && diagnostic.Code == 2322
    })
    if global == withheld || assignment == withheld {
      t.Fatalf("%s: missing global type %v and wrong assignment %v, want both %v: %+v", name, global, assignment, !withheld, diagnostics)
    }
  }
  prepared, code := command{stderr: os.Stderr}.prepareDumpCommand([]string{"--cwd", root})
  if prepared == nil {
    t.Fatalf("dump command exited %d", code)
  }
  requireStandingFindings("one-shot dump", prepared.origin.Diagnostics, false)
  _ = prepared.program.Close()

  // A partial generation has to keep what a plugin published, and the edge of
  // the edited file into it.
  artifacts := []graph.Artifact{{Address: "docs/sale.md#pricing", Kind: "markdown_section", File: "docs/sale.md", Line: 7}}
  open := func() (*graphSession, error) {
    return newGraphSessionWithArtifacts(root, "tsconfig.json", artifacts, driver.LoadProgramOptions{})
  }
  session, err := open()
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if snapshot, _, _, err := snapshotGraphShardState(session); err != nil || snapshot == nil {
    t.Fatalf("initial shard snapshot = snapshot:%v error:%v", snapshot != nil, err)
  }
  // A file edited beside its dependency still leads to its own consumers.
  names := map[string]string{}
  for file := range authoredGraphFiles(session.compiler.Program()) {
    names[filepath.Base(file)] = file
  }
  reached := []string{}
  for file := range invalidatedGraphFiles(session.compiler.Program(), session.graphStore.reverseDependencies, []string{names["base.ts"], names["impl.ts"]}, []string{names["base.ts"]}) {
    reached = append(reached, filepath.Base(file))
  }
  if sort.Strings(reached); !slices.Equal(reached, []string{"base.ts", "consumer.ts", "impl.ts"}) {
    t.Fatalf("an edited dependency and its edited user reach %v", reached)
  }
  if !session.compiler.Program().IncrementalDiagnostics() {
    t.Fatal("the session checks every file again after each edit")
  }
  requireStandingFindings("initial", committedServeDiagnostics(session), false)
  assertServeShardFactsMatchFullDump(t, session)

  impl := filepath.Join(root, "src", "impl.ts")
  implement := func(body string) error {
    return os.WriteFile(impl, []byte("import { Base } from './base';\n/** @evidence docs/sale.md#pricing States the rule. */\nexport class Impl implements Base { run(): void { "+body+" } }\n"), 0o644)
  }
  if err := implement("const touched = true; void touched;"); err != nil {
    t.Fatal(err)
  }
  snapshot, mode, changed, err := snapshotGraphShardState(session)
  if err != nil {
    t.Fatal(err)
  }
  if snapshot == nil || mode != serveModeIncremental || !changed {
    t.Fatalf("edited shard snapshot = snapshot:%v mode:%q changed:%v", snapshot != nil, mode, changed)
  }
  requireStandingFindings("a body edit", committedServeDiagnostics(session), false)
  assertServeShardFactsMatchFullDump(t, session)
  citations := 0
  for _, committed := range session.graphStore.shards {
    for _, edge := range committed.shard.Edges {
      if edge.Kind == "doc_ref" && edge.To == artifacts[0].Address {
        citations++
      }
    }
  }
  if citations != 1 {
    t.Fatalf("the edited declaration cites its document %d times, want 1", citations)
  }

  // A session opened on the same disk owes nothing to the resident one.
  dependency := filepath.Join(root, "packages", "dep")
  parked := filepath.Join(root, "parked")
  added := filepath.Join(root, "src", "added.ts")
  for _, stage := range []struct {
    name string
    move func() error
    mode string
  }{
    {"an edited module augmentation", func() error {
      return os.WriteFile(augment, []byte(augmentation("Two")), 0o644)
    }, serveModeIncremental},
    {"a script's body", func() error {
      return os.WriteFile(global, []byte(script("GlobalOne", "const one = new GlobalOne(); return one;")), 0o644)
    }, serveModeIncremental},
    {"an edited script", func() error {
      return os.WriteFile(global, []byte(script("GlobalTwo", "return new GlobalTwo();")), 0o644)
    }, serveModeIncremental},
    {"an emptied script", func() error {
      return os.WriteFile(global, nil, 0o644)
    }, serveModeRebuild},
    {"a private body", func() error {
      return os.WriteFile(private, []byte(hidden("first", "Hidden", "first", "const one = 1; return one;")), 0o644)
    }, serveModeIncremental},
    {"a renamed private object", func() error {
      return os.WriteFile(private, []byte(hidden("renamed", "Hidden", "renamed", "return 1;")), 0o644)
    }, serveModeIncremental},
    {"another private object", func() error {
      return os.WriteFile(private, []byte(hidden("renamed", "Hidden", "second", "return 1;")), 0o644)
    }, serveModeIncremental},
    {"an unnamed object", func() error {
      return os.WriteFile(private, []byte(hidden("renamed", "Hidden", "{ run(): number { return 4; } }", "return 1;")), 0o644)
    }, serveModeIncremental},
    {"a named object again", func() error {
      return os.WriteFile(private, []byte(hidden("renamed", "Hidden", "renamed", "return 1;")), 0o644)
    }, serveModeIncremental},
    {"a renamed private class", func() error {
      return os.WriteFile(private, []byte(hidden("renamed", "Moved", "renamed", "return 1;")), 0o644)
    }, serveModeIncremental},
    {"a syntax error", func() error {
      return implement("const touched = ;")
    }, serveModeIncremental},
    {"a repaired syntax error", func() error {
      return implement("const touched = 1; void touched;")
    }, serveModeIncremental},
    {"a new file", func() error {
      return os.WriteFile(added, []byte("import { consume } from './consumer';\nexport const added = consume;\n"), 0o644)
    }, ""},
    {"a removed linked package", func() error { return os.Rename(dependency, parked) }, ""},
    {"a restored linked package", func() error { return os.Rename(parked, dependency) }, ""},
    {"a deleted file", func() error { return os.Remove(added) }, ""},
    {"another compiler option", func() error {
      return os.WriteFile(filepath.Join(root, "tsconfig.json"), []byte(strings.Replace(config, `"strict": true`, `"strict": false`, 1)), 0o644)
    }, ""},
  } {
    if err := stage.move(); err != nil {
      t.Fatal(err)
    }
    snapshot, mode, changed, err := snapshotGraphShardState(session)
    if err != nil || snapshot == nil || !changed || stage.mode != "" && mode != stage.mode {
      t.Fatalf("%s: snapshot:%v mode:%q changed:%v error:%v", stage.name, snapshot != nil, mode, changed, err)
    }
    if extracted := session.graphStore.extractedFiles; (stage.name == "a script's body" || stage.name == "a private body") && len(extracted) != 1 {
      t.Fatalf("%s extracted %v, want the edited file alone", stage.name, extracted)
    }
    requireStandingFindings(stage.name, committedServeDiagnostics(session), stage.name == "a syntax error")
    fresh, err := open()
    if err != nil {
      t.Fatal(err)
    }
    complete, err := projectGraphDump(fresh)
    _ = fresh.Close()
    if err != nil {
      t.Fatal(err)
    }
    t.Log(stage.name)
    assertServeShardFactsMatchDump(t, session, complete)
    linked := 0
    for _, node := range complete.Nodes {
      if node.Name == "dependencyValue" {
        linked++
      }
    }
    want := 1
    if stage.name == "a removed linked package" {
      want = 0
    }
    if linked != want {
      t.Fatalf("%s: the linked declaration has %d nodes, want %d", stage.name, linked, want)
    }
  }
}

func assertServeShardFactsMatchFullDump(t *testing.T, session *graphSession) {
  t.Helper()
  complete, err := projectGraphDump(session)
  if err != nil {
    t.Fatal(err)
  }
  assertServeShardFactsMatchDump(t, session, complete)
}

func assertServeShardFactsMatchDump(t *testing.T, session *graphSession, complete graph.Dump) {
  t.Helper()
  var nodes []graph.DumpNode
  var edges []graph.DumpEdge
  diagnostics := committedServeDiagnostics(session)
  for _, committed := range session.graphStore.shards {
    nodes = append(nodes, committed.shard.Nodes...)
    edges = append(edges, committed.shard.Edges...)
  }
  if !reflect.DeepEqual(canonicalJSONRows(nodes), canonicalJSONRows(complete.Nodes)) {
    t.Fatal("committed shard nodes differ from complete-build oracle")
  }
  if !reflect.DeepEqual(canonicalJSONRows(edges), canonicalJSONRows(complete.Edges)) {
    t.Fatal("committed shard edges differ from complete-build oracle")
  }
  if !reflect.DeepEqual(canonicalJSONRows(diagnostics), canonicalJSONRows(complete.Diagnostics)) {
    t.Fatal("committed shard diagnostics differ from complete-build oracle")
  }

  // A complete projection over the committed store sends what differs from it,
  // and builds the indexes the next edit reads without the incremental code.
  snapshot, whole, err := projectFullGraphShards(session)
  if err != nil {
    t.Fatal(err)
  }
  if len(snapshot.Upserts) != 0 || len(snapshot.Deletes) != 0 || snapshot.Generation != session.graphStore.generation {
    t.Fatalf("a complete projection replaces %v and deletes %v", upsertedShardKeys(snapshot), snapshot.Deletes)
  }
  indexes := func(store *serveGraphStore) map[string]any {
    owned := map[string][]string{}
    for file, ids := range store.fileNodes {
      owned[file] = slices.Sorted(slices.Values(ids))
    }
    return map[string]any{
      "manifest": store.manifest(nil), "shard set": store.combined, "reported shards": store.reported, "source keys": store.sourceKeys, "source files": store.sourceFiles, "spellings": store.spellings,
      "node owners": store.nodeOwners, "references": store.references, "external nodes": store.externalNodes,
      "nodes": slices.Sorted(maps.Keys(store.nodes)), "file nodes": owned, "external wire ids": store.externalWireIDs,
      "implementation sources": store.implementationSources, "reverse dependencies": store.reverseDependencies,
    }
  }
  expected := indexes(whole)
  for name, index := range indexes(session.graphStore) {
    if !reflect.DeepEqual(index, expected[name]) {
      t.Errorf("the %s of the store are %v, want %v", name, index, expected[name])
    }
  }
}

// committedServeDiagnostics gathers the findings of every committed shard.
func committedServeDiagnostics(session *graphSession) []graph.Diagnostic {
  var diagnostics []graph.Diagnostic
  for _, committed := range session.graphStore.shards {
    diagnostics = append(diagnostics, committed.shard.Diagnostics...)
  }
  return diagnostics
}

func canonicalJSONRows[T any](values []T) []string {
  rows := make([]string, 0, len(values))
  for _, value := range values {
    encoded, err := json.Marshal(value)
    if err != nil {
      panic(err)
    }
    rows = append(rows, string(encoded))
  }
  sort.Strings(rows)
  return rows
}
