package graph

import "testing"

// TestEveryLiteralOfARepeatedVarHasNodes verifies the relations of an object
// literal start at nodes of the graph, whichever declaration of its variable
// holds it (samchon/ttsc#4011).
//
//  1. Declare one name twice with an object, and another first with a number.
//  2. Require the calls of every member, each from a node that exists.
//  3. Require the members of the first declaration alone on the variable.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program, and the complete list of its calls is read. An end without a node is listed with a question mark.
// @evidence contracts/testing.md#independent-expectations Every call and every member is written in the fixture.
// @evidence contracts/testing.md#distinguishing-cases The second literal holds a member and a nested one. A variable whose first declaration is no object has no members, and its second literal still has nodes.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestEveryLiteralOfARepeatedVarHasNodes(t *testing.T) {
  fixture := buildSources(t, map[string]string{"main.ts": `declare function first(): void;
declare function second(): void;
var api = { open: () => first() };
var api = { close: () => second(), nested: { deep: () => second() } };
var plain = 1;
var plain = { late: () => second() };
`})
  requireList(t, "calls", fixture.edges("calls"), []string{
    "api calls first",
    "api calls second",
    "api.close calls second",
    "api.nested calls second",
    "api.nested.deep calls second",
    "api.open calls first",
    "plain calls second",
    "plain.late calls second",
  })
  for name, want := range map[string][]string{"api": {"open"}, "plain": {}} {
    node := fixture.graph.Nodes[fixture.id(t, "main.ts", name, NodeVariable)]
    if node == nil {
      t.Errorf("%s has no node", name)
      continue
    }
    members := []string{}
    for _, member := range node.ObjectMembers {
      members = append(members, member.Name)
    }
    requireList(t, "members of "+name, members, want)
  }
}
