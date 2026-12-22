package main

import (
  "path/filepath"
  "reflect"
  "slices"
  "strings"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeShardsRefuseAGenerationThatBreaksARule verifies the producer commits
// a generation only when its shards own every fact exactly once.
//
// The client refuses such a generation too, but it can then only drop the
// producer. A producer that refuses keeps its previous generation and says
// which shard is wrong.
//
//  1. Break one rule at a time in a first generation of four shards.
//  2. Break one rule at a time in the delta over that generation, where only the
//     shards marked dirty are read again.
//  3. Commit the valid deltas: nothing moved, withdrawn shards, a moved finding.
//     Every list of an answer has one order, whatever order its rows came in.
//  4. Hand the partition facts and findings whose file no source owns, and two
//     spellings of one file that disagree.
//
// @evidence contracts/testing.md#behavioral-verification The real commit, partition, external and finding operations run over authored shards; each refusal's message and each accepted delta's sequence, base, upserts and deletes are read.
// @evidence contracts/testing.md#independent-expectations Every message is written out, and each delta follows from the one authored change. Where a rule names two owners in map order, the text before them is compared.
// @evidence contracts/testing.md#distinguishing-cases Each broken generation differs from the accepted one by a single fact, and the delta rules are tried where the first-generation rules do not look: at shards nobody marked and nodes an unchanged shard still references.
// @evidence contracts/testing.md#execution-ownership In-process values only; no compiler, file or program.
func TestServeShardsRefuseAGenerationThatBreaksARule(t *testing.T) {
  runBesideOthers(t)
  type shards = map[string]serveGraphShard
  node := func(id string) graph.DumpNode {
    return graph.DumpNode{ID: id, Kind: "function", File: strings.Split(id, "#")[0]}
  }
  source := func(key, file string, nodes ...graph.DumpNode) serveGraphShard {
    return serveGraphShard{Key: key, Source: &graph.SourceDigest{File: file}, Nodes: nodes}
  }
  external := graph.DumpNode{ID: "lib.d.ts#Lib", Kind: "class", File: "lib.d.ts", External: true}
  artifact := graph.DumpNode{ID: "guide.md", Kind: "markdown_document", File: "guide.md"}
  generation := func() shards {
    caller := source("a", "a.ts", node("a.ts#a"))
    caller.Edges = []graph.DumpEdge{{From: "a.ts#a", To: "b.ts#b", Kind: "calls"}, {From: "a.ts#a", To: external.ID, Kind: "calls"}}
    return shards{
      "a":      caller,
      "b":      source("b", "b.ts", node("b.ts#b")),
      "config": {Key: "config", Config: &graph.FileDigest{File: "tsconfig.json", Digest: "c"}},
      "meta":   {Key: "meta", Nodes: []graph.DumpNode{external, artifact}, Diagnostics: []graph.Diagnostic{{Message: "global"}}},
    }
  }
  change := func(key string, edit func(*serveGraphShard)) func(shards) {
    return func(all shards) {
      shard := all[key]
      edit(&shard)
      all[key] = shard
    }
  }
  identity := serveGraphIdentity{project: filepath.ToSlash(t.TempDir()), target: "tsconfig.json", caseSensitive: true}
  provenance := graph.Provenance{Universe: graph.Universe{Configs: []graph.FileDigest{{File: "tsconfig.json", Digest: "c"}}}}

  refuse := func(name string, err error, want string) {
    t.Helper()
    if err == nil || !strings.HasPrefix(err.Error(), "ttscgraph: "+want) {
      t.Errorf("%s: got %v, want %q", name, err, want)
    }
  }

  // 1. A first generation.
  for _, broken := range []struct {
    name string
    edit func(shards)
    want string
  }{
    {"a key of another shard", change("a", func(s *serveGraphShard) { s.Key = "b" }), `invalid graph shard identity: "a"`},
    {"no key", func(all shards) { all[""] = serveGraphShard{} }, `invalid graph shard identity: ""`},
    {"a key with a separator", func(all shards) { all["a\x00"] = serveGraphShard{Key: "a\x00"} }, `invalid graph shard identity: "a\x00"`},
    {"a source that is a config", change("a", func(s *serveGraphShard) { s.Config = &graph.FileDigest{File: "a.ts"} }), "shard a claims both a source and a config input"},
    {"a config with a node", change("config", func(s *serveGraphShard) { s.Nodes = []graph.DumpNode{node("tsconfig.json#x")} }), "config shard config unexpectedly owns graph facts"},
    {"a config with an edge", change("config", func(s *serveGraphShard) { s.Edges = []graph.DumpEdge{{}} }), "config shard config unexpectedly owns graph facts"},
    {"one config twice", func(all shards) {
      all["other"] = serveGraphShard{Key: "other", Config: &graph.FileDigest{File: "tsconfig.json", Digest: "c"}}
    }, "config input tsconfig.json has more than one shard"},
    {"one source twice", func(all shards) { all["other"] = source("other", "a.ts") }, "source input a.ts is owned by both "},
    {"no config", func(all shards) { delete(all, "config") }, "config shards do not cover the build universe"},
    {"another config", change("config", func(s *serveGraphShard) { s.Config.Digest = "d" }), "config shard disagrees with universe input tsconfig.json"},
    {"a node of another source", change("b", func(s *serveGraphShard) { s.Nodes[0].File = "a.ts" }), "source shard b owns node b.ts#b from a.ts"},
    {"an external node in a source", change("b", func(s *serveGraphShard) { s.Nodes[0].External = true }), "source shard b owns node b.ts#b from b.ts"},
    {"a finding of another source", change("b", func(s *serveGraphShard) { s.Diagnostics = []graph.Diagnostic{{File: "a.ts"}} }), "source shard b owns diagnostic from a.ts"},
    {"an edge without a source", change("meta", func(s *serveGraphShard) { s.Edges = []graph.DumpEdge{{}} }), "non-source shard meta unexpectedly owns edges"},
    {"a config with another finding", change("config", func(s *serveGraphShard) { s.Diagnostics = []graph.Diagnostic{{File: "a.ts"}} }), "config shard config owns diagnostic from a.ts"},
    {"an authored node without a source", change("meta", func(s *serveGraphShard) { s.Nodes = append(s.Nodes, node("c.ts#c")) }), "metadata shard meta owns authored node c.ts#c"},
    {"a file's finding without a source", change("meta", func(s *serveGraphShard) { s.Diagnostics[0].File = "a.ts" }), "metadata shard meta owns diagnostic from a.ts"},
    {"one node twice", change("a", func(s *serveGraphShard) {
      s.Nodes = append(s.Nodes, graph.DumpNode{ID: "b.ts#b", File: "a.ts"})
    }), "node b.ts#b is owned by both "},
    {"an edge from another shard", change("a", func(s *serveGraphShard) { s.Edges[0].From = "b.ts#b" }), "shard a does not own edge source b.ts#b"},
    {"an edge to nothing", change("a", func(s *serveGraphShard) { s.Edges[0].To = "gone" }), "edge target is absent from committed shards: gone"},
  } {
    all := generation()
    broken.edit(all)
    _, _, _, _, err := commitServeGraphSnapshot(identity, provenance, nil, all, nil, true)
    refuse(broken.name, err, broken.want)
  }

  first, committed, owners, incoming, err := commitServeGraphSnapshot(identity, provenance, nil, generation(), nil, true)
  if err != nil {
    t.Fatal(err)
  }
  if first.Sequence != 1 || first.BaseSequence != 0 || first.BaseGeneration != "" || len(first.Upserts) != 4 || len(first.Manifest) != 4 || len(first.Deletes) != 0 {
    t.Fatalf("first generation: %+v", first)
  }
  for index, key := range []string{"a", "b", "config", "meta"} {
    if first.Manifest[index].Key != key || first.Upserts[index].Shard.Key != key {
      t.Errorf("place %d of the first generation has %s and %s, want %s", index, first.Manifest[index].Key, first.Upserts[index].Shard.Key, key)
    }
  }
  prior := &serveGraphStore{sequence: first.Sequence, generation: first.Generation, shards: committed, nodeOwners: owners, incomingEdges: incoming}

  // 2 and 3. A delta over it.
  type delta struct{ upserts, deletes []string }
  for _, step := range []struct {
    name  string
    edit  func(shards)
    dirty []string
    want  string
    delta delta
  }{
    {name: "an unmarked new shard", edit: func(all shards) { all["n"] = source("n", "n.ts") }, want: "new graph shard n was not marked dirty"},
    {name: "a marked absent shard", dirty: []string{"n"}, want: "dirty graph shard n is absent from the next generation"},
    {name: "no config", edit: func(all shards) { delete(all, "config") }, want: "config shards do not cover the build universe"},
    {name: "a node of another source", edit: change("b", func(s *serveGraphShard) { s.Nodes[0].File = "a.ts" }), dirty: []string{"b"}, want: "source shard b owns node b.ts#b from a.ts"},
    {name: "a node an unchanged shard owns", edit: func(all shards) {
      all["n"] = source("n", "n.ts", graph.DumpNode{ID: "b.ts#b", File: "n.ts"})
    }, dirty: []string{"n"}, want: "node b.ts#b is owned by both b and n"},
    {name: "an edge from another shard", edit: change("a", func(s *serveGraphShard) { s.Edges[0].From = "b.ts#b" }), dirty: []string{"a"}, want: "shard a does not own edge source b.ts#b"},
    {name: "an edge to nothing", edit: change("a", func(s *serveGraphShard) { s.Edges[0].To = "gone" }), dirty: []string{"a"}, want: "edge target is absent from committed shards: gone"},
    {name: "a removed node still referenced", edit: change("b", func(s *serveGraphShard) { s.Nodes = nil }), dirty: []string{"b"}, want: "removed node b.ts#b is still referenced by an unchanged shard"},
    {name: "a withdrawn shard still referenced", edit: func(all shards) { delete(all, "b") }, want: "removed node b.ts#b is still referenced by an unchanged shard"},

    {name: "marked but the same", dirty: []string{"a", "b"}},
    {name: "a withdrawn shard", edit: func(all shards) { delete(all, "a") }, delta: delta{deletes: []string{"a"}}},
    {name: "several withdrawn shards", edit: func(all shards) {
      delete(all, "a")
      delete(all, "b")
      delete(all, "meta")
    }, delta: delta{deletes: []string{"a", "b", "meta"}}},
    {name: "a moved finding", edit: change("b", func(s *serveGraphShard) { s.Diagnostics = []graph.Diagnostic{{File: "b.ts", Code: 1}} }), dirty: []string{"b"}, delta: delta{upserts: []string{"b"}}},
  } {
    all := generation()
    if step.edit != nil {
      step.edit(all)
    }
    dirty := map[string]bool{}
    for _, key := range step.dirty {
      dirty[key] = true
    }
    snapshot, _, _, _, err := commitServeGraphSnapshot(identity, provenance, prior, all, dirty, false)
    if step.want != "" {
      refuse("delta: "+step.name, err, step.want)
      continue
    }
    if err != nil {
      t.Errorf("delta: %s: %v", step.name, err)
      continue
    }
    upserts := []string{}
    for _, upsert := range snapshot.Upserts {
      upserts = append(upserts, upsert.Shard.Key)
    }
    if snapshot.Sequence != 2 || snapshot.BaseSequence != 1 || snapshot.BaseGeneration != first.Generation ||
      !slices.Equal(upserts, step.delta.upserts) || !slices.Equal(snapshot.Deletes, step.delta.deletes) ||
      (snapshot.Generation == first.Generation) != (step.name == "marked but the same") {
      t.Errorf("delta: %s: %+v", step.name, snapshot)
    }
  }

  // The digest covers the rows, so their order may not depend on who found them.
  ordered := serveGraphShard{
    Nodes:       []graph.DumpNode{{ID: "a"}, {ID: "b"}},
    Edges:       []graph.DumpEdge{{From: "a", To: "a", Kind: "x"}, {From: "a", To: "a", Kind: "y"}, {From: "a", To: "b", Kind: "a"}, {From: "b", To: "a", Kind: "a"}},
    Diagnostics: []graph.Diagnostic{{Code: 1, Message: "x"}, {Code: 1, Message: "y"}},
  }
  found := serveGraphShard{Nodes: slices.Clone(ordered.Nodes), Edges: slices.Clone(ordered.Edges), Diagnostics: slices.Clone(ordered.Diagnostics)}
  slices.Reverse(found.Nodes)
  slices.Reverse(found.Edges)
  slices.Reverse(found.Diagnostics)
  normalizeServeGraphShard(&found)
  if !reflect.DeepEqual(found, ordered) {
    t.Errorf("normalized rows: %+v", found)
  }
  // The client reads each list, so an empty one is no null.
  var empty serveGraphShard
  normalizeServeGraphShard(&empty)
  if empty.Nodes == nil || empty.Edges == nil || empty.Diagnostics == nil {
    t.Errorf("normalized empty shard: %#v", empty)
  }

  // 4. Facts that name no owner.
  file := identity.project + "/a.ts"
  alias := identity.project + "/./a.ts"
  partition := func(sources []graph.SourceDigest, facts graph.DumpFacts, resolutions map[string]string) error {
    _, _, _, _, _, err := partitionServeGraphFacts(identity, graph.Provenance{Sources: sources}, facts, nil, nil, resolutions)
    return err
  }
  refuse("a node without a source", partition(nil, graph.DumpFacts{Nodes: []graph.DumpNode{node("c.ts#c")}}, nil), "node source is absent from shard manifest: c.ts")
  refuse("an edge without a node", partition(nil, graph.DumpFacts{Edges: []graph.DumpEdge{{From: "c.ts#c"}}}, nil), "edge source node is absent from shard facts: c.ts#c")
  spellings := []graph.SourceDigest{{File: file}, {File: alias}}
  refuse("aliases that resolve apart", partition(spellings, graph.DumpFacts{}, map[string]string{file: "1", alias: "2"}), "source aliases ")
  if err := partition(spellings, graph.DumpFacts{}, map[string]string{file: "1", alias: "1"}); err != nil {
    t.Errorf("aliases of one source: %v", err)
  }
  _, _, err = normalizeServeGraphProvenance(identity.project, graph.Provenance{Universe: graph.Universe{Configs: []graph.FileDigest{{File: file}, {File: alias}}}}, true)
  refuse("one config under two paths", err, "config paths ")
  refuse("an external endpoint nobody described", installExternalShard(shards{}, identity, nil, map[string]int{"lib": 1, "released": 0}), "external edge target is absent from committed endpoints: lib")

  // A finding goes to its owner, whatever it carried before, and takes the wire
  // path the owner already holds: neither file here exists on disk.
  key := metadataServeGraphShardKey(identity)
  config := identity.project + "/config/tsconfig.json"
  held := shards{
    "a": {Source: &graph.SourceDigest{File: "a.ts"}, Diagnostics: []graph.Diagnostic{{File: "a.ts", Code: 1}}},
    "b": {Source: &graph.SourceDigest{File: "b.ts"}, Diagnostics: []graph.Diagnostic{{File: "b.ts", Code: 1}}},
    "c": {Config: &graph.FileDigest{File: "held.json"}},
    key: {},
  }
  reported := []graph.Diagnostic{{File: file, Code: 1}, {File: config, Code: 3}, {Code: 2, Message: "y"}, {Code: 2, Message: "x"}}
  moved, err := assignServeGraphDiagnostics(held, identity, reported, map[string]string{file: "a", config: "c"})
  if err != nil {
    t.Fatal(err)
  }
  if moved["a"] || !moved["b"] || !moved["c"] || !moved[key] || len(held["b"].Diagnostics) != 0 ||
    !slices.Equal(held["c"].Diagnostics, []graph.Diagnostic{{File: "held.json", Code: 3}}) ||
    !slices.Equal(held[key].Diagnostics, []graph.Diagnostic{{Code: 2, Message: "x"}, {Code: 2, Message: "y"}}) {
    t.Errorf("assigned findings: moved %v, held %+v", moved, held)
  }
  _, err = assignServeGraphDiagnostics(held, identity, reported, nil)
  refuse("a finding without a source", err, "diagnostic source is absent from shard manifest: "+file)
}
