package main

import (
  "reflect"
  "testing"

  "github.com/samchon/ttsc/packages/ttsc/internal/graph"
)

// TestSummarizeCountsAGraph verifies the numbers the structural benchmark
// publishes for a graph.
//
// The coverage is the share of workspace files with an edge to another file. An
// edge within one file, or to a node that is not there, would raise it without a
// relation between files (samchon/ttsc#3586).
//
//  1. Summarize a graph with five workspace files and an external one: two files
//     name each other, one names the external file, one names only itself and one
//     names a missing node.
//  2. Compare every member, with each kind of edge that does not occur at zero.
//  3. Summarize an empty graph, whose coverage is zero.
//
// @evidence contracts/testing.md#behavioral-verification The production reduction reads real graph records and its whole result is compared.
// @evidence contracts/testing.md#independent-expectations The counts and the share of three files in five are worked out by hand from the authored nodes and edges. The kinds are written out here.
// @evidence contracts/testing.md#distinguishing-cases An edge between files, within a file, to an external file and to no node, and a graph without files separate the rules of the coverage.
// @evidence contracts/testing.md#execution-ownership One Go test function calls the reduction in this process; no project is loaded.
func TestSummarizeCountsAGraph(t *testing.T) {
  nodes := map[string]*graph.Node{}
  for id, file := range map[string]string{
    "a": "/p/a.ts", "a2": "/p/a.ts", "b": "/p/b.ts", "c": "/p/c.ts", "d": "/p/d.ts", "e": "/p/e.ts",
  } {
    nodes[id] = &graph.Node{ID: id, File: file}
  }
  nodes["lib"] = &graph.Node{ID: "lib", File: "bundled:///libs/lib.d.ts", External: true}

  got := summarize(&graph.Graph{Nodes: nodes, Edges: []*graph.Edge{
    {From: "a", To: "b", Kind: graph.EdgeValueCall},
    {From: "a", To: "a2", Kind: graph.EdgeValueCall},
    {From: "c", To: "lib", Kind: graph.EdgeTypeRef},
    {From: "d", To: "d", Kind: graph.EdgeValueAccess},
    {From: "e", To: "missing", Kind: graph.EdgeDocRef},
  }}, 9)
  want := metrics{
    SourceFiles:   9,
    Nodes:         7,
    ExternalNodes: 1,
    Edges: map[string]int{
      "heritage":        0,
      "member-relation": 0,
      "value-call":      2,
      "value-access":    1,
      "type-ref":        1,
      "doc-ref":         1,
      "exports":         0,
    },
    EdgeVocabulary: "internal",
    TotalEdges:     5,
    SymbolFiles:    5,
    CoveredFiles:   3,
    Coverage:       0.6,
  }
  if !reflect.DeepEqual(got, want) {
    t.Errorf("the graph was summarized as\n%+v, want\n%+v", got, want)
  }

  if empty := summarize(&graph.Graph{}, 0); empty.Coverage != 0 || empty.SymbolFiles != 0 || empty.CoveredFiles != 0 {
    t.Errorf("an empty graph has coverage %v of %d files", empty.Coverage, empty.SymbolFiles)
  }
}
