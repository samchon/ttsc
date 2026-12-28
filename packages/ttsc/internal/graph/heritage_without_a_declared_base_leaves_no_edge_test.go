package graph

import "testing"

// TestHeritageWithoutADeclaredBaseLeavesNoEdge verifies a class is related to
// its base only where the heritage clause names a declaration of the graph.
//
//  1. Extend the result of a call, a destructured constructor and a class.
//  2. Bind a class expression to a destructuring, which gives it no name.
//  3. Require the relation of the class that names its base.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program, and the complete list of its heritage edges is read.
// @evidence contracts/testing.md#independent-expectations Only one clause of the fixture consists of the name of a declared class.
// @evidence contracts/testing.md#distinguishing-cases All four clauses lead to the class Known. A call, a destructured value and a class without a name stand between it and three of them.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestHeritageWithoutADeclaredBaseLeavesNoEdge(t *testing.T) {
  fixture := buildSources(t, map[string]string{"main.ts": `declare function mixin<T>(base: T): T;
class Known {}
const library = { Base: Known };
const { Base } = library;
export class FromCall extends mixin(Known) {}
export class FromBinding extends Base {}
export class FromName extends Known {}
export const { name } = class extends Known {};
`})
  requireList(t, "heritage", fixture.edges("extends", "implements"), []string{"FromName extends Known"})
}
