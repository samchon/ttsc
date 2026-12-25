package main

import (
  "bytes"
  "encoding/json"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestServeDigestsProveTextAfterParsing verifies the digest of a shard is the
// one its reader computes, whatever bytes the source holds.
//
// The client parses a shard and encodes it again to prove the digest. For a
// byte that is no UTF-8 the encoder had written an escape where the client
// writes the character, so the client refused every answer with such a source
// (samchon/ttsc#2919).
//
//  1. Encode shards with a stray byte, half a surrogate pair, U+FFFD itself and
//     text that spells its escape.
//  2. Parse each and encode it again, as the reader does.
//  3. Require the same bytes, the same digest and the expected text.
//
// @evidence contracts/testing.md#behavioral-verification The real shard encoder writes the bytes and the digest that a second encoding of the parsed shard must repeat.
// @evidence contracts/testing.md#independent-expectations encoding/json parses and writes the second copy. That copy has valid text only, so the encoder under test has nothing to replace in it.
// @evidence contracts/testing.md#distinguishing-cases One byte, three bytes, the character that replaces them, its escape spelled after one and after two backslashes, and plain text differ.
// @evidence contracts/testing.md#execution-ownership In-process values; no compiler, file or program.
func TestServeDigestsProveTextAfterParsing(t *testing.T) {
  runBesideOthers(t)
  for _, item := range []struct{ text, want string }{
    {"caf\xE9", "caf\uFFFD"},
    {"\xED\xA0\xBD!", "\uFFFD\uFFFD\uFFFD!"},
    {"\uFFFD", "\uFFFD"},
    {`\ufffd`, `\ufffd`},
    {`\\ufffd` + "\xE9", `\\ufffd` + "\uFFFD"},
    {"plain", "plain"},
  } {
    shard := serveGraphShard{
      Key:   "1:source:src/main.ts",
      Nodes: []graph.DumpNode{{ID: "src/main.ts#main:function", Name: item.text}},
    }
    digest, encoded, err := encodeServeGraphShard(&shard)
    if err != nil {
      t.Fatal(err)
    }
    var parsed serveGraphShard
    if err := json.Unmarshal(encoded, &parsed); err != nil {
      t.Fatal(err)
    }
    if parsed.Nodes[0].Name != item.want {
      t.Errorf("%q arrives as %q, want %q", item.text, parsed.Nodes[0].Name, item.want)
    }
    again, err := json.Marshal(parsed)
    if err != nil {
      t.Fatal(err)
    }
    if !bytes.Equal(again, encoded) {
      t.Errorf("%q is written as\n%s\nand read as\n%s", item.text, encoded, again)
    }
    if proven, err := digestJSON(parsed); err != nil || proven != digest {
      t.Errorf("%q: the reader computes %s, %v; want %s", item.text, proven, err, digest)
    }
  }
}
