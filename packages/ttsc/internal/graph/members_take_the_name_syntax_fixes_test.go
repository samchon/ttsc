package graph

import "testing"

// TestMembersTakeTheNameSyntaxFixes verifies a member is indexed where its key
// is a literal in any spelling, and a class or object takes the name of the
// variable that holds it.
//
//  1. Write object keys as parenthesized, template and bigint literals, a
//     spread, a dynamic key and a private name, behind two wrappers.
//  2. Write a type literal with a call and an index signature.
//  3. Write a parameter property in a class expression.
//  4. Require exactly the members with a fixed name.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program. Its complete declarations, one member outline and one access are read.
// @evidence contracts/testing.md#independent-expectations The value of each literal key is written in the fixture. A bigint literal keeps the suffix the source gives it.
// @evidence contracts/testing.md#distinguishing-cases Fixed keys stand beside a spread, a dynamic key, a private name and signatures without a name.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestMembersTakeTheNameSyntaxFixes(t *testing.T) {
  fixture := buildSources(t, map[string]string{"main.ts": "const extra = { z: 1 };\n" +
    "export const table = <Record<string, unknown>>({\n" +
    "  [(\"parens\")]: 1,\n" +
    "  [`template`]: 1,\n" +
    "  [2n]: 1,\n" +
    "  3n: 1,\n" +
    "  nested: { ...extra, deep: 1 },\n" +
    "  [extra.z]: 1,\n" +
    "  #hidden: 1,\n" +
    "})!;\n" +
    "export type Calls = { (): void; [key: string]: unknown; named: string };\n" +
    "export const Maker = class {\n" +
    "  constructor(public width: number) {}\n" +
    "  grow(): number { return this.width; }\n" +
    "};\n"})
  requireList(t, "declarations", fixture.declarations(), []string{
    "Calls", "Calls.named",
    "Maker", "Maker.__constructor", "Maker.grow", "Maker.width",
    "extra", "extra.z",
    "table", "table.2n", "table.3n", "table.nested", "table.nested.deep", "table.parens", "table.template",
  })
  members := []string{}
  for _, member := range fixture.graph.Nodes[fixture.id(t, "main.ts", "table", NodeVariable)].ObjectMembers {
    members = append(members, member.Name)
  }
  requireList(t, "outline", members, []string{"parens", "template", "2n", "3n", "nested"})
  if !hasEdge(fixture.graph, fixture.id(t, "main.ts", "Maker.grow", NodeMethod), fixture.id(t, "main.ts", "Maker.width", NodeVariable), EdgeValueAccess) {
    t.Error("Maker.grow does not read Maker.width")
  }
}
