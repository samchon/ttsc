package graph

import "testing"

// TestWireNodeIDsShareAliasResolution verifies one path vocabulary resolves a
// file once for its own coordinate and for every node id naming it.
//
// A resident generation asks for the same source in its provenance, its shards,
// its node ids and its external identities. A vocabulary per question resolved
// the links of each path four to five times (samchon/ttsc#2668).
//
//  1. Start one vocabulary and count its link resolutions.
//  2. Ask for a dependency's file, two of its declarations and its module.
//  3. Require one resolution, distinct ids and the same portable coordinate.
//  4. Give an id without the grammar, and start a vocabulary of a relative root.
//
// @evidence contracts/testing.md#behavioral-verification File and NodeID answer from one resolution of the named file; an id without the grammar and a relative root are errors of the vocabulary.
// @evidence contracts/testing.md#independent-expectations The coordinate node_modules/pkg/index.d.ts is written out, and one is the number of distinct paths asked for.
// @evidence contracts/testing.md#distinguishing-cases A plain file, two symbols of it and its module, whose name is a path too, are asked of one value, so a second resolution by any of them is counted.
// @evidence contracts/testing.md#execution-ownership The operations run on authored strings with a counting resolver; the constructor may look up the ancestors of the absent root. No Program or process is started.
func TestWireNodeIDsShareAliasResolution(t *testing.T) {
  source := "C:/checkout/app/node_modules/pkg/index.d.ts"
  coordinate := "node_modules/pkg/index.d.ts"
  paths := NewWirePaths("C:/checkout/app")
  resolutions := 0
  paths.mapper.canonicalize = func(path string) string {
    resolutions++
    return path
  }
  if file := paths.File(source); file != coordinate {
    t.Fatalf("file = %q", file)
  }
  seen := map[string]bool{}
  for _, id := range []string{
    nodeID(source, "First", NodeClass),
    nodeID(source, "Second", NodeClass),
    nodeID(source, source, NodeModule),
  } {
    wire := paths.NodeID(id)
    if seen[wire] || nodeFile(wire) != coordinate {
      t.Errorf("%s = %q", id, wire)
    }
    seen[wire] = true
  }
  if !seen[nodeID(coordinate, coordinate, NodeModule)] {
    t.Errorf("the module is not named by its coordinate: %v", seen)
  }
  if resolutions != 1 {
    t.Errorf("one file was resolved %d times", resolutions)
  }
  if err := paths.Err(); err != nil {
    t.Errorf("valid ids gave the error %v", err)
  }
  if wire := paths.NodeID("no grammar"); wire != "" || paths.Err() == nil {
    t.Errorf("an id without the grammar was mapped to %q: %v", wire, paths.Err())
  }
  if NewWirePaths("checkout").Err() == nil {
    t.Error("a relative root was accepted")
  }
}
