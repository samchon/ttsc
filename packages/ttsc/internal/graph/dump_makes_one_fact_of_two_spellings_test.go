package graph

import (
  "maps"
  "slices"
  "strings"
  "testing"
)

// TestDumpMakesOneFactOfTwoSpellings verifies the declarations and the
// relations of a file that a link gives a second path are one on the wire.
//
// A Program holds such a file as two sources (samchon/ttsc#3767). Each has the
// whole declaration, but another file exports or implements it through only one
// of them, and the result may not depend on which was read first.
//
//  1. Spell one source under two paths. Export a class through one of them, and
//     assign its implementation through both, on two lines.
//  2. Project the graph with its relations in both orders. Require one node that
//     has what either spelling has, and one edge with the first evidence.
//  3. Ignore one spelling, then both.
//  4. Publish an artifact under the id of the class.
//
// @evidence contracts/testing.md#behavioral-verification The real projection maps an authored graph through a mapper that resolves one folder to another, and every merged field is read.
// @evidence contracts/testing.md#independent-expectations The ids, the lines and the flags are written out from the authored positions. A file is tracked while Git tracks one of its paths.
// @evidence contracts/testing.md#distinguishing-cases Each spelling has something the other lacks, so keeping either alone is wrong. The relations come in both orders, and an artifact of the same id is another thing.
// @evidence contracts/testing.md#execution-ownership Authored values only; the link is a function of the test.
func TestDumpMakesOneFactOfTwoSpellings(t *testing.T) {
  root := "C:/checkout/app"
  real, alias, user := root+"/real/a.ts", root+"/alias/a.ts", root+"/user.ts"
  shared := "class Shared { run() {} idle() {} }\n"
  sources := map[string]string{real: shared, alias: shared, user: "first;\nsecond;\n"}
  first, second := 0, len("first;\n")

  nodes := map[string]*Node{}
  put := func(file, name string, kind NodeKind, edit func(*Node)) string {
    node := &Node{ID: nodeID(file, name, kind), Name: name, Simple: name, Kind: kind, File: file, End: 5}
    if edit != nil {
      edit(node)
    }
    nodes[node.ID] = node
    return node.ID
  }
  implement := func(position int) func(*Node) {
    return func(node *Node) {
      node.ImplementationFile, node.ImplementationPos, node.ImplementationEnd = user, position, position+5
    }
  }
  caller := put(user, "caller", NodeFunction, nil)
  realClass := put(real, "Shared", NodeClass, implement(second))
  aliasClass := put(alias, "Shared", NodeClass, func(node *Node) {
    implement(first)(node)
    node.Exported = true
  })
  put(real, "Shared.run", NodeMethod, implement(second))
  put(alias, "Shared.run", NodeMethod, nil)
  put(real, "Shared.idle", NodeMethod, nil)
  put(alias, "Shared.idle", NodeMethod, nil)
  edges := []*Edge{
    {From: caller, To: realClass, Kind: EdgeValueCall, Origin: "call", Pos: second, End: second + 5},
    {From: caller, To: aliasClass, Kind: EdgeValueCall, Origin: "call", Pos: first, End: first + 5},
    {From: caller, To: aliasClass, Kind: EdgeTypeRef, Pos: -1, End: -1},
    {From: caller, To: realClass, Kind: EdgeTypeRef, Pos: second, End: second + 5},
    {From: realClass, To: caller, Kind: EdgeTypeRef, Pos: -1, End: -1},
    {From: aliasClass, To: caller, Kind: EdgeTypeRef, Pos: -1, End: -1},
  }
  project := func(ignored map[string]bool) DumpFacts {
    t.Helper()
    paths := NewWirePaths(root)
    paths.mapper.canonicalize = func(path string) string { return strings.Replace(path, "/alias/", "/real/", 1) }
    facts, err := NewDumpFacts(&Graph{Nodes: nodes, Edges: edges}, paths, ignored, sources)
    if err != nil {
      t.Fatal(err)
    }
    return facts
  }

  for _, order := range []string{"forward", "backward"} {
    facts := project(nil)
    lines := map[string]int{}
    for _, node := range facts.Nodes {
      if _, twice := lines[node.ID]; twice {
        t.Errorf("%s: %s has two nodes", order, node.ID)
      }
      lines[node.ID] = 0
      if node.Implementation != nil {
        lines[node.ID] = node.Implementation.StartLine
      }
      if node.Exported != (node.ID == "real/a.ts#Shared:class") {
        t.Errorf("%s: %s is exported: %v", order, node.ID, node.Exported)
      }
    }
    if !maps.Equal(lines, map[string]int{
      "user.ts#caller:function":      0,
      "real/a.ts#Shared:class":       1,
      "real/a.ts#Shared.run:method":  2,
      "real/a.ts#Shared.idle:method": 0,
    }) {
      t.Errorf("%s: the nodes and the lines of their implementations are %v", order, lines)
    }
    evidence := map[string]int{}
    for _, edge := range facts.Edges {
      line := 0
      if edge.Evidence != nil {
        line = edge.Evidence.StartLine
      }
      evidence[edge.From+" "+edge.Kind+" "+edge.To] = line
    }
    if len(facts.Edges) != len(evidence) || !maps.Equal(evidence, map[string]int{
      "user.ts#caller:function calls real/a.ts#Shared:class":    1,
      "user.ts#caller:function type_ref real/a.ts#Shared:class": 2,
      "real/a.ts#Shared:class type_ref user.ts#caller:function": 0,
    }) {
      t.Errorf("%s: the edges and the lines of their evidence are %v", order, evidence)
    }
    slices.Reverse(edges)
  }

  isIgnored := func(files ...string) bool {
    ignored := map[string]bool{}
    for _, file := range files {
      ignored[file] = true
    }
    for _, node := range project(ignored).Nodes {
      if node.ID == "real/a.ts#Shared:class" {
        return node.Ignored
      }
    }
    t.Fatal("the class has no node")
    return false
  }
  if isIgnored(alias) || isIgnored(real) || !isIgnored(alias, real) {
    t.Error("a file is not ignored exactly when both of its paths are")
  }

  nodes["artifact"] = &Node{ID: "real/a.ts#Shared:class", Name: "Shared", Simple: "Shared", Kind: "markdown_document", File: root + "/guide.md"}
  kinds := []string{}
  for _, node := range project(nil).Nodes {
    if node.ID == "real/a.ts#Shared:class" {
      kinds = append(kinds, node.Kind)
    }
  }
  if slices.Sort(kinds); len(kinds) < 2 || !slices.Contains(kinds, "markdown_document") {
    t.Errorf("an artifact of the class's id merged with it: %v", kinds)
  }
}
