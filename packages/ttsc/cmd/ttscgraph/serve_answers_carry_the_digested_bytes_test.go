package main

import (
  "bytes"
  "encoding/json"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeAnswersCarryTheDigestedBytes verifies a response line is the one the
// JSON encoder writes, though its shards are encoded for their digests only.
//
// Encoding them again doubled the cost of every answer (samchon/ttsc#2668).
//
//  1. Encode shards whose text needs every escape, and answer with none, one and
//     two of them, compactly and in full.
//  2. Answer an error whose text looks like the place the shards go to.
//  3. Take the shards away, leave their bytes, and require the same line.
//
// @evidence contracts/testing.md#behavioral-verification The real writer and the real shard encoder produce the lines that are compared.
// @evidence contracts/testing.md#independent-expectations encoding/json writes the expected line from the same values without the writer. A shard that is gone could not be encoded a second time.
// @evidence contracts/testing.md#distinguishing-cases Answers without a snapshot, without a shard and with several differ in every branch of the writer.
// @evidence contracts/testing.md#execution-ownership In-process values and a buffer; no compiler, file or program.
func TestServeAnswersCarryTheDigestedBytes(t *testing.T) {
  runBesideOthers(t)
  upsert := func(key string) serveGraphShardUpsert {
    shard := serveGraphShard{Key: key, Nodes: []graph.DumpNode{{ID: key + "#<T>&\"\u2028\\", Name: `"upserts":[]`}}}
    digest, encoded, err := encodeServeGraphShard(&shard)
    if err != nil {
      t.Fatal(err)
    }
    return serveGraphShardUpsert{Digest: digest, Shard: shard, encoded: encoded}
  }
  snapshot := func(upserts ...serveGraphShardUpsert) *serveGraphSnapshot {
    return &serveGraphSnapshot{
      Project:      `/"upserts":[]`,
      Capabilities: []string{"a<b"},
      Universe:     &graph.Universe{},
      Upserts:      append([]serveGraphShardUpsert{}, upserts...),
      Deletes:      []string{"3:config:gone.json"},
      Manifest:     []serveGraphShardReference{{Key: "a", Digest: "1"}},
    }
  }
  compact := snapshot(upsert("a"))
  compact.universeHeld = true
  compact.compact()
  answered := newServeResponse(7)
  for _, step := range []struct {
    name     string
    response serveResponse
  }{
    {"an error", errorResponse(3, `no "upserts":[] here`)},
    {"no shard", serveResponse{Snapshot: snapshot()}},
    {"one shard", serveResponse{Snapshot: snapshot(upsert("a")), Mode: serveModeIncremental}},
    {"two shards", serveResponse{Snapshot: snapshot(upsert("a"), upsert("b"))}},
    {"a compact transaction", serveResponse{Snapshot: compact}},
    {"nothing", answered},
  } {
    var want, line bytes.Buffer
    if err := json.NewEncoder(&want).Encode(step.response); err != nil {
      t.Fatal(err)
    }
    if step.response.Snapshot != nil {
      for index := range step.response.Snapshot.Upserts {
        step.response.Snapshot.Upserts[index].Shard = serveGraphShard{}
      }
    }
    if err := writeServeResponse(&line, step.response); err != nil || line.String() != want.String() {
      t.Errorf("%s: %v\n%s\nwant\n%s", step.name, err, line.String(), want.String())
    }
  }
}
