package main

import (
  "errors"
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
//  2. Break one rule at a time in the replacements of an edit, where the unchanged
//     shards are known only through the store's indexes. None of it may change the
//     store.
//  3. Accept the valid replacements: nothing moved, a moved finding, a node that
//     leaves with its last reference. Applied, each leaves the store a complete
//     projection of the same shards makes. Withdraw shards from the latter.
//     Every list of an answer has one order, whatever order its rows came in.
//  4. Hand the partition facts and findings whose file no source owns, and two
//     spellings of one file that disagree.
//
// @evidence contracts/testing.md#behavioral-verification The real commit, advance, partition and finding operations run over authored shards; each refusal's message, each accepted transaction's coordinates, upserts and deletes, and the whole store are read.
// @evidence contracts/testing.md#independent-expectations Every message is written out, and each transaction follows from the one authored change. The store after an edit is compared with the one a complete projection builds without the incremental code. Where a rule names two owners in map order, the text before them is compared.
// @evidence contracts/testing.md#distinguishing-cases Each broken generation differs from the accepted one by a single fact, and the rules of an edit are tried where the first-generation rules do not look: at nodes an unchanged shard owns or still references.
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
  identity := serveGraphIdentity{project: filepath.ToSlash(t.TempDir()), target: "tsconfig.json"}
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
    _, _, err := commitServeGraphSnapshot(identity, provenance, nil, all, nil, false)
    refuse(broken.name, err, broken.want)
  }

  commit := func(prior *serveGraphStore, all shards, compact bool) (*serveGraphSnapshot, *serveGraphStore) {
    t.Helper()
    snapshot, store, err := commitServeGraphSnapshot(identity, provenance, prior, all, countServeGraphReferences(nil, all), compact)
    if err != nil {
      t.Fatal(err)
    }
    return snapshot, store
  }
  first, prior := commit(nil, generation(), false)
  if first.Sequence != 1 || first.BaseSequence != 0 || first.BaseGeneration != "" || len(first.Upserts) != 4 || len(first.Manifest) != 4 || len(first.Deletes) != 0 {
    t.Fatalf("first generation: %+v", first)
  }
  for index, key := range []string{"a", "b", "config", "meta"} {
    if first.Manifest[index].Key != key || first.Upserts[index].Shard.Key != key {
      t.Errorf("place %d of the first generation has %s and %s, want %s", index, first.Manifest[index].Key, first.Upserts[index].Shard.Key, key)
    }
  }
  _, twin := commit(nil, generation(), false)
  spared, _ := commit(nil, generation(), true)
  if spared.Manifest != nil || spared.Universe == nil || len(spared.Upserts) != 4 || spared.Generation == first.Generation {
    t.Fatalf("first compact generation: %+v", spared)
  }

  // 2 and 3. The replacements of an edit, which reach the unchanged shards only
  // through the indexes of the store.
  find := func(s *serveGraphShard) { s.Diagnostics = []graph.Diagnostic{{File: "b.ts", Code: 1}} }
  release := func(all shards) {
    change("a", func(s *serveGraphShard) { s.Edges = s.Edges[1:] })(all)
    change("b", func(s *serveGraphShard) { s.Nodes = nil })(all)
  }
  for _, step := range []struct {
    name     string
    replaced []string
    edit     func(shards)
    want     string
    upserts  []string
  }{
    {name: "a shard the base lacks", replaced: []string{"n"}, edit: func(all shards) { all["n"] = source("n", "n.ts") }, want: "graph shard n is absent from the base generation"},
    {name: "another key", replaced: []string{"b"}, edit: change("b", func(s *serveGraphShard) { s.Key = "a" }), want: "graph shard b was replaced by one of another input"},
    {name: "another source", replaced: []string{"b"}, edit: change("b", func(s *serveGraphShard) { s.Source.File = "c.ts" }), want: "graph shard b was replaced by one of another input"},
    {name: "no source", replaced: []string{"b"}, edit: change("b", func(s *serveGraphShard) { s.Source = nil }), want: "graph shard b was replaced by one of another input"},
    {name: "a source that is a config", replaced: []string{"b"}, edit: change("b", func(s *serveGraphShard) { s.Config = &graph.FileDigest{} }), want: "graph shard b was replaced by one of another input"},
    {name: "another config", replaced: []string{"config"}, edit: change("config", func(s *serveGraphShard) { s.Config.Digest = "d" }), want: "graph shard config was replaced by one of another input"},
    {name: "a config with a node", replaced: []string{"config"}, edit: change("config", func(s *serveGraphShard) { s.Nodes = []graph.DumpNode{node("tsconfig.json#x")} }), want: "graph shard config was replaced by one of another input"},
    {name: "a node of another source", replaced: []string{"b"}, edit: change("b", func(s *serveGraphShard) { s.Nodes[0].File = "a.ts" }), want: "source shard b owns node b.ts#b from a.ts"},
    {name: "a node an unchanged shard owns", replaced: []string{"a"}, edit: change("a", func(s *serveGraphShard) {
      s.Nodes = append(s.Nodes, graph.DumpNode{ID: "b.ts#b", File: "a.ts"})
    }), want: "node b.ts#b is owned by both b and a"},
    {name: "one node twice", replaced: []string{"b"}, edit: change("b", func(s *serveGraphShard) { s.Nodes = append(s.Nodes, s.Nodes[0]) }), want: "node b.ts#b is owned by both b and b"},
    {name: "an edge from another shard", replaced: []string{"a"}, edit: change("a", func(s *serveGraphShard) { s.Edges[0].From = "b.ts#b" }), want: "shard a does not own edge source b.ts#b"},
    {name: "an edge to nothing", replaced: []string{"a"}, edit: change("a", func(s *serveGraphShard) { s.Edges[0].To = "gone" }), want: "edge target is absent from committed shards: gone"},
    {name: "an edge to a node removed with it", replaced: []string{"a", "b"}, edit: change("b", func(s *serveGraphShard) { s.Nodes = nil }), want: "edge target is absent from committed shards: b.ts#b"},
    {name: "a removed node still referenced", replaced: []string{"b"}, edit: change("b", func(s *serveGraphShard) { s.Nodes = nil }), want: "removed node b.ts#b is still referenced by an unchanged shard"},

    {name: "the same shards", replaced: []string{"a", "b"}, upserts: []string{}},
    {name: "a moved finding", replaced: []string{"b"}, edit: change("b", find), upserts: []string{"b"}},
    {name: "a node released with its last reference", replaced: []string{"a", "b"}, edit: release, upserts: []string{"a", "b"}},
  } {
    all := generation()
    if step.edit != nil {
      step.edit(all)
    }
    replacements := shards{}
    for _, key := range step.replaced {
      replacements[key] = all[key]
    }
    // A compact transaction is judged and applied as a complete one is, and
    // only names its generation otherwise.
    for name, compact := range map[string]bool{first.Generation: false, spared.Generation: true} {
      snapshot, advance, err := advanceServeGraphSnapshot(prior, replacements, countServeGraphReferences(prior, replacements), compact)
      // Validation alone changes nothing, so a refused edit leaves its base whole.
      if !reflect.DeepEqual(prior, twin) {
        t.Fatalf("delta: %s changed the store before it was applied", step.name)
      }
      if step.want != "" {
        refuse("delta: "+step.name, err, step.want)
        continue
      }
      if err != nil {
        t.Errorf("delta: %s: %v", step.name, err)
        continue
      }
      if snapshot.Sequence != 2 || snapshot.BaseSequence != 1 || snapshot.BaseGeneration != first.Generation ||
        !slices.Equal(upsertedShardKeys(snapshot), step.upserts) || len(snapshot.Deletes) != 0 ||
        (snapshot.Universe == nil) != compact || (snapshot.Manifest == nil) != compact ||
        (snapshot.Generation == name) != (step.name == "the same shards") {
        t.Errorf("delta: %s: compact %v: %+v", step.name, compact, snapshot)
      }
      // Applied, it leaves what a complete projection of the same shards makes,
      // and that projection sends the same shards.
      complete, whole := commit(prior, all, compact)
      if !slices.Equal(upsertedShardKeys(complete), step.upserts) || len(complete.Deletes) != 0 || !reflect.DeepEqual(complete.Manifest, snapshot.Manifest) {
        t.Errorf("complete: %s: upserts %v, deletes %v, manifest %v", step.name, upsertedShardKeys(complete), complete.Deletes, complete.Manifest)
      }
      _, edited := commit(nil, generation(), false)
      edited.advance(snapshot, advance)
      if !reflect.DeepEqual(edited, whole) {
        t.Errorf("delta: %s: compact %v left %+v, want %+v", step.name, compact, edited, whole)
      }
    }
  }

  // A shard leaves only with a complete projection.
  withdrawn := generation()
  for _, key := range []string{"a", "b", "meta"} {
    delete(withdrawn, key)
  }
  if snapshot, _ := commit(prior, withdrawn, false); !slices.Equal(snapshot.Deletes, []string{"a", "b", "meta"}) || len(snapshot.Upserts) != 0 {
    t.Errorf("withdrawn shards: deletes %v, upserts %v", snapshot.Deletes, upsertedShardKeys(snapshot))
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
  _, err := fillServeGraphShards(shards{}, graph.DumpFacts{Nodes: []graph.DumpNode{node("c.ts#c")}})
  refuse("a node without a source", err, "node source is absent from shard manifest: c.ts")
  _, err = fillServeGraphShards(shards{}, graph.DumpFacts{Edges: []graph.DumpEdge{{From: "c.ts#c"}}})
  refuse("an edge without a node", err, "edge source node is absent from shard facts: c.ts#c")

  // Only two spellings of one file have their references compared. A config that
  // is imported too leaves its findings to the source.
  compared := []string{}
  resolve := func(resolutions map[string]string) func(string) ([]string, error) {
    return func(file string) ([]string, error) {
      compared = append(compared, file)
      if resolution, known := resolutions[file]; known {
        return []string{resolution}, nil
      }
      return nil, errors.New("ttscgraph: unprojected " + file)
    }
  }
  spelled := graph.Provenance{
    Sources:  []graph.SourceDigest{{File: file, Checker: "1"}, {File: alias, Checker: "1"}},
    Universe: graph.Universe{Configs: []graph.FileDigest{{File: file, Digest: "2"}}},
  }
  wires := map[string]string{file: "a.ts", alias: "a.ts"}
  _, _, _, err = openServeGraphShards(spelled, wires, resolve(map[string]string{file: "1", alias: "2"}))
  refuse("aliases that resolve apart", err, "source aliases ")
  _, _, _, err = openServeGraphShards(spelled, wires, resolve(nil))
  refuse("a first alias without references", err, "unprojected "+file)
  _, _, _, err = openServeGraphShards(spelled, wires, resolve(map[string]string{file: "1"}))
  refuse("a second alias without references", err, "unprojected "+alias)
  compared = nil
  opened, keys, files, err := openServeGraphShards(spelled, wires, resolve(map[string]string{file: "1", alias: "1"}))
  if err != nil || !slices.Equal(compared, []string{file, alias}) || len(opened) != 3 ||
    keys[file] != "1:source:a.ts" || keys[alias] != keys[file] || files[keys[file]] != file ||
    opened["3:config:a.ts"].Config == nil {
    t.Errorf("aliases of one source: %v compared %v, opened %v, keys %v, files %v", err, compared, opened, keys, files)
  }
  compared, spelled.Sources = nil, spelled.Sources[:1]
  if _, _, _, err := openServeGraphShards(spelled, wires, resolve(nil)); err != nil || compared != nil {
    t.Errorf("one spelling of a source: %v compared %v", err, compared)
  }
  if key := sourceServeGraphShardKey("bundled:///libs/lib.es5.d.ts"); key != "2:source:bundled:///libs/lib.es5.d.ts" {
    t.Errorf("a default library has the key %s", key)
  }
  _, _, err = normalizeServeGraphProvenance(graph.NewWirePaths(identity.project), graph.Provenance{Universe: graph.Universe{Configs: []graph.FileDigest{{File: file}, {File: alias}}}})
  refuse("one config under two paths", err, "config paths ")

  // A finding goes to its owner, whatever it carried before, and takes the wire
  // path the owner already holds: no file here exists on disk. A committed shard
  // joins the replaced ones only when its findings moved. One that neither had
  // findings nor has one now is not visited: "e" is held as such a shard, and a
  // visit would clear the finding it wrongly carries (samchon/ttsc#2694).
  config, standing := identity.project+"/config/tsconfig.json", identity.project+"/d.ts"
  finding := func(file string, code int) serveGraphShard {
    return serveGraphShard{Source: &graph.SourceDigest{File: file}, Diagnostics: []graph.Diagnostic{{File: file, Code: code}}}
  }
  base := map[string]committedServeGraphShard{
    "a":                        {shard: finding("a.ts", 7)},
    "b":                        {shard: finding("b.ts", 1)},
    "c":                        {shard: serveGraphShard{Config: &graph.FileDigest{File: "held.json"}}},
    "d":                        {shard: finding("d.ts", 4)},
    "e":                        {shard: finding("e.ts", 5)},
    metadataServeGraphShardKey: {},
  }
  carrying := map[string]bool{"a": true, "b": true, "d": true}
  replaced := shards{"a": {Source: &graph.SourceDigest{File: "a.ts"}}}
  reported := []graph.Diagnostic{{File: file, Code: 1}, {File: config, Code: 3}, {File: standing, Code: 4}, {Code: 2, Message: "y"}, {Code: 2, Message: "x"}}
  if err := assignServeGraphDiagnostics(base, carrying, replaced, reported, map[string]string{file: "a", config: "c", standing: "d"}); err != nil {
    t.Fatal(err)
  }
  assigned := map[string][]graph.Diagnostic{}
  for key, shard := range replaced {
    assigned[key] = shard.Diagnostics
  }
  if !reflect.DeepEqual(assigned, map[string][]graph.Diagnostic{
    "a":                        {{File: "a.ts", Code: 1}},
    "b":                        nil,
    "c":                        {{File: "held.json", Code: 3}},
    metadataServeGraphShardKey: {{Code: 2, Message: "x"}, {Code: 2, Message: "y"}},
  }) {
    t.Errorf("assigned findings: %+v", assigned)
  }
  refuse("a finding without a source", assignServeGraphDiagnostics(base, carrying, replaced, reported, nil), "diagnostic source is absent from shard manifest: "+file)
}
