package main

import (
  "fmt"
  "runtime"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeShardsEditCostFollowsTheEdit verifies that a compact transaction of
// one replaced shard costs the same in a small and in a large project.
//
// The server cloned the shard manifest and hashed it with the universe for
// every edit, about 110 bytes for each source (samchon/ttsc#2694).
//
//  1. Commit a generation of 8 sources and one of 2056.
//  2. Replace one shard of each several times, and take the fewest bytes one
//     transaction allocated.
//  3. Require less than one byte of difference for each source more.
//  4. Require the complete form to exceed that, so the count sees such work.
//
// @evidence contracts/testing.md#behavioral-verification The real advance validates, encodes, names and applies each replacement; the runtime counts the bytes it allocates.
// @evidence contracts/testing.md#independent-expectations One entry of a manifest holds a key and a digest of 64 characters, so work that visits the entries and keeps anything of them allocates more than one byte for each.
// @evidence contracts/testing.md#distinguishing-cases The two projects differ in the shards nobody touches alone. The complete form differs from the compact one in the manifest alone.
// @evidence contracts/testing.md#execution-ownership In-process values only. The test runs alone, because the count is of the whole process.
func TestServeShardsEditCostFollowsTheEdit(t *testing.T) {
  runAlone(t)
  const small, large = 8, 2056
  allocated := func(sources int, compact bool) uint64 {
    shards := map[string]serveGraphShard{}
    source := func(index, code int) serveGraphShard {
      file := fmt.Sprintf("src/%05d.ts", index)
      return serveGraphShard{
        Key:         sourceServeGraphShardKey(file),
        Source:      &graph.SourceDigest{File: file},
        Nodes:       []graph.DumpNode{{ID: file + "#value", Kind: "function", File: file}},
        Diagnostics: []graph.Diagnostic{{File: file, Code: code}},
      }
    }
    for index := range sources {
      shard := source(index, 0)
      shards[shard.Key] = shard
    }
    _, store, err := commitServeGraphSnapshot(serveGraphIdentity{}, graph.Provenance{}, nil, shards, map[string]int{}, compact)
    if err != nil {
      t.Fatal(err)
    }
    least := ^uint64(0)
    for attempt := range 8 {
      shard := source(3, attempt+1)
      replacements := map[string]serveGraphShard{shard.Key: shard}
      var before, after runtime.MemStats
      runtime.ReadMemStats(&before)
      snapshot, step, err := advanceServeGraphSnapshot(store, replacements, map[string]int{}, compact)
      if err != nil {
        t.Fatal(err)
      }
      store.advance(snapshot, step)
      runtime.ReadMemStats(&after)
      if len(snapshot.Upserts) != 1 {
        t.Fatalf("one replaced shard sent %d", len(snapshot.Upserts))
      }
      least = min(least, after.TotalAlloc-before.TotalAlloc)
    }
    return least
  }
  if few, many := allocated(small, true), allocated(large, true); many > few+(large-small) {
    t.Errorf("a compact edit allocated %d bytes among %d sources and %d among %d", few, small, many, large)
  }
  if few, many := allocated(small, false), allocated(large, false); many <= few+(large-small) {
    t.Errorf("the count does not see a manifest: %d bytes among %d sources and %d among %d", few, small, many, large)
  }
}
