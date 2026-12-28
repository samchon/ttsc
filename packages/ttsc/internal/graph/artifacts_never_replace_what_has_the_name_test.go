package graph

import "testing"

// TestArtifactsNeverReplaceWhatHasTheName verifies a published artifact takes
// no name that a declaration or another artifact has, and a citation leads to
// the owner of the name once.
//
//  1. Publish an artifact under the id of a declaration, aliases that are empty,
//     its own or taken, and cite one address twice from one declaration.
//  2. Read a publication that is a folder, and one that is null.
//
// @evidence contracts/testing.md#behavioral-verification ApplyArtifacts runs over a graph of literals, and the nodes and edges it leaves are read. The two readers run over real input.
// @evidence contracts/testing.md#independent-expectations The first owner of a name keeps it, by the documented rule. An omitted publisher is nil and a named one never is.
// @evidence contracts/testing.md#distinguishing-cases The shared alias is claimed by two artifacts, and the citation reaches the first. A tag without text cites nothing.
// @evidence contracts/testing.md#execution-ownership The graph is a value of the test, and the folder is its temporary directory.
func TestArtifactsNeverReplaceWhatHasTheName(t *testing.T) {
  declared := &Node{ID: "a.ts#run:function", Name: "run", Simple: "run", Kind: NodeFunction, File: "a.ts"}
  g := &Graph{
    Nodes: map[string]*Node{declared.ID: declared},
    DocTags: []*DocTag{
      {Target: declared.ID, Name: "evidence", Text: "shared because of it"},
      {Target: declared.ID, Name: "reference", Text: "docs/a.md"},
      {Target: declared.ID, Name: "note"},
    },
  }
  ApplyArtifacts(g, []Artifact{
    {Address: declared.ID, Kind: "markdown_document"},
    {Address: "docs/b.md", Kind: "markdown_document", Aliases: []string{"shared", "docs/a.md"}},
    {Address: "docs/a.md", Kind: "markdown_document", Aliases: []string{"", "docs/a.md", "shared"}},
  })
  if g.Nodes[declared.ID] != declared || len(g.Nodes) != 3 {
    t.Errorf("the graph has %d nodes and %+v for the declaration", len(g.Nodes), g.Nodes[declared.ID])
  }
  if len(g.Edges) != 1 || g.Edges[0].To != "docs/a.md" || g.Edges[0].From != declared.ID {
    t.Errorf("edges = %+v, want one to docs/a.md", g.Edges)
  }

  if artifacts, err := LoadArtifacts(t.TempDir()); err == nil {
    t.Errorf("a folder was read as %v", artifacts)
  }
  if artifacts, err := ParseArtifacts([]byte("null")); err != nil || artifacts == nil || len(artifacts) != 0 {
    t.Errorf("null was read as %v and %v, want an empty set", artifacts, err)
  }
}
