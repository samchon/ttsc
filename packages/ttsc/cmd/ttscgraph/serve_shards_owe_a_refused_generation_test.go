package main

import (
  "maps"
  "path/filepath"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeShardsOweARefusedGeneration verifies a generation that cannot be
// published leaves the committed one as it was, and is made again by the next
// request although no file moved in between.
//
// The compiler has already taken the edit when a projection fails. A server
// that forgot it would confirm the older graph for good.
//
//  1. Publish a project whose config has a finding of its own.
//  2. For an edit, and for a complete projection of the same Program, spoil one
//     thing: a document on another filesystem root, a document with the id of a
//     class, a declaration of a file the Program lacks, a config nobody owns, and
//     a relative project root. Require the named error, the same store and an
//     owed change.
//  3. Undo each and ask again. Require the owed mode, and facts equal to a
//     complete projection.
//
// @evidence contracts/testing.md#behavioral-verification One real session answers every request. The error, the committed generation, the owed change and the facts after it are read.
// @evidence contracts/testing.md#independent-expectations Each error names the spoiled thing. The owed mode is the one of the refused request, and the facts are compared with a projection that uses no store.
// @evidence contracts/testing.md#distinguishing-cases The five reasons stop a projection at five places, and each is tried with a partial and with a complete graph, which have their own code. The change owed by a refused complete projection stays the same one after another invalidation.
// @evidence contracts/testing.md#execution-ownership The session runs in this process over a temporary folder, without a Git command.
func TestServeShardsOweARefusedGeneration(t *testing.T) {
  root := t.TempDir()
  source := filepath.Join(root, "src", "index.ts")
  // declarationMap without declaration is a mistake of the config file.
  writeGraphFile(t, filepath.Join(root, "tsconfig.json"), `{
  "compilerOptions": { "lib": ["es5"], "skipLibCheck": true, "target": "ES2022", "module": "commonjs", "declarationMap": true },
  "include": ["src"]
}`)
  edit := func(body string) {
    writeGraphFile(t, source, "export class Standing { run(): string { return \""+body+"\"; } }\n")
  }
  edit("first")
  session, err := newGraphSession(root, "tsconfig.json")
  if err != nil {
    t.Fatal(err)
  }
  defer session.Close()
  if _, _, _, err := snapshotGraphShardState(session); err != nil {
    t.Fatal(err)
  }
  store := session.graphStore
  config := ""
  for file, key := range store.sourceKeys {
    if committed := store.shards[key].shard; committed.Config != nil && len(committed.Diagnostics) != 0 {
      config = file
    }
  }
  if config == "" {
    t.Fatal("no config has a finding")
  }

  ask := func(session *graphSession) error {
    _, _, _, err := snapshotGraphShardState(session)
    return err
  }
  publish := func(artifact graph.Artifact) func(*graphSession) func() {
    return func(session *graphSession) func() {
      session.artifacts = []graph.Artifact{artifact}
      return func() { session.artifacts = nil }
    }
  }
  for _, row := range []struct {
    name  string
    spoil func(*graphSession) func()
    ask   func(*graphSession) error
    want  string
  }{
    {"a document on another root", publish(graph.Artifact{Address: "docs.md", Kind: "markdown_document", File: "z:/docs.md"}), ask, "different filesystem roots"},
    {"a document with the id of a class", publish(graph.Artifact{Address: "src/index.ts#Standing:class", Kind: "markdown_document", File: "docs.md"}), ask, "node src/index.ts#Standing:class is owned by both "},
    {"a file the Program lacks", func(*graphSession) func() { return func() {} }, func(session *graphSession) error {
      prepared, _, _, _, _, err := session.prepareShardSnapshot()
      if err != nil {
        return err
      }
      absent := filepath.ToSlash(filepath.Join(root, "src", "absent.ts"))
      id := absent + "#gone:function"
      prepared.built.Nodes[id] = &graph.Node{ID: id, Name: "gone", Simple: "gone", Kind: "function", File: absent}
      _, _, err = prepared.publish(nil, false)
      return err
    }, "node source is absent from shard manifest: src/absent.ts"},
    {"a config nobody owns", func(session *graphSession) func() {
      digests, keys := session.configDigests, maps.Clone(store.sourceKeys)
      session.configDigests = nil
      delete(store.sourceKeys, config)
      return func() { session.configDigests, store.sourceKeys = digests, keys }
    }, ask, "diagnostic source is absent from shard manifest: " + config},
    {"a relative project", func(session *graphSession) func() {
      cwd := session.cwd
      session.cwd = "relative-project"
      return func() { session.cwd = cwd }
    }, ask, "project root "},
  } {
    for _, complete := range []bool{false, true} {
      name, mode := row.name+" in an edit", serveModeIncremental
      if complete {
        name, mode = row.name+" in a complete projection", serveModeRebuild
        session.invalidateArtifacts()
      } else {
        edit(row.name)
      }
      store = session.graphStore
      sequence, generation := store.sequence, store.generation
      repair := row.spoil(session)
      if err := row.ask(session); err == nil || !strings.Contains(err.Error(), row.want) {
        t.Fatalf("%s: got %v, want %q", name, err, row.want)
      }
      if session.graphStore != store || store.sequence != sequence || store.generation != generation {
        t.Fatalf("%s: a refused generation was committed", name)
      }
      owed := session.pending
      if owed == nil || owed.full != complete {
        t.Fatalf("%s: the next request owes %+v", name, owed)
      }
      if complete {
        if session.invalidateArtifacts(); session.pending != owed {
          t.Errorf("%s: a second invalidation replaced the owed change", name)
        }
      }
      repair()
      snapshot, got, _, err := snapshotGraphShardState(session)
      if err != nil || snapshot == nil || got != mode || snapshot.BaseGeneration != generation || session.pending != nil {
        t.Fatalf("%s: the repaired request gave snapshot:%v mode:%q error:%v", name, snapshot != nil, got, err)
      }
      assertServeShardFactsMatchFullDump(t, session)
    }
  }
}
