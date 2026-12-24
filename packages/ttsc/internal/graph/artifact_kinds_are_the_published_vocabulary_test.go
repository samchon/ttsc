package graph

import "testing"

// TestArtifactKindsAreThePublishedVocabulary verifies the predicate for artifact
// nodes knows every kind that ingestion gives to one, and no other.
//
// The predicate runs for each node of a dump and names the kinds itself. A kind
// added to ingestion alone would be stored in the shard of a source.
//
//  1. Ask about the kind of every published vocabulary entry.
//  2. Ask about declaration kinds and an unknown one.
//
// @evidence contracts/testing.md#behavioral-verification The shipped predicate answers for the kinds the shipped ingestion table assigns.
// @evidence contracts/testing.md#independent-expectations The ingestion table defines what an artifact is, and it does not use the predicate. The other kinds are declarations by the schema.
// @evidence contracts/testing.md#distinguishing-cases Every artifact kind is asked beside a declaration, a module and a kind that does not exist.
// @evidence contracts/testing.md#execution-ownership Constants in the test process.
func TestArtifactKindsAreThePublishedVocabulary(t *testing.T) {
  for name, kind := range artifactNodeKinds {
    if !IsArtifactKind(kind) {
      t.Errorf("%s is ingested as %s, which is no artifact kind", name, kind)
    }
  }
  for _, kind := range []NodeKind{NodeFunction, NodeVariable, NodeModule, "unknown"} {
    if IsArtifactKind(kind) {
      t.Errorf("%s is taken for an artifact kind", kind)
    }
  }
}
