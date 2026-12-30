package graph

import "testing"

// TestUsesWithoutANodeLeaveNoEdge verifies a use whose declaration is no node
// leaves no edge, even where a node has the same name.
//
// Ids are made of names. A property of an anonymous type, a method of an
// unbound class or the name of a function expression would otherwise lead to an
// unrelated declaration.
//
//  1. Use such declarations beside exported ones of their names, an index, a
//     local variable that receives a function, and a name that does not exist.
//  2. Read a JSON module and a member of it.
//  3. Require the two calls that reach a node, and no other use.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program. The complete lists of its declarations and of its uses are read.
// @evidence contracts/testing.md#independent-expectations Each use is written in the fixture, and the language decides which declaration it reaches.
// @evidence contracts/testing.md#distinguishing-cases The exported size and press share their names with declarations that have no node. The local walk and the function made are nodes and are reached.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestUsesWithoutANodeLeaveNoEdge(t *testing.T) {
  fixture := buildSources(t, map[string]string{
    "data.json": `{ "version": 1 }`,
    "main.ts": `import data from "./data.json";
export const size = 1;
export function press(): void {}
export function made(): { size: number } {
  return { size: 2 };
}
export function user(list: string[], index: number): void {
  made().size;
  list[index];
  new (class { press(): void {} })().press();
  const walk = function press(): void { press(); };
  let later: () => void;
  later = () => { walk(); };
  later();
}
export function reader(): number { return data.version; }
export type Gone = typeof missing;
export class Host {
  build(): { depth: number } { return { depth: 1 }; }
}
`,
  })
  requireList(t, "declarations", fixture.declarations(), []string{
    "Gone", "Host", "Host.build", "made", "press", "reader", "size", "user", "user.walk",
  })
  requireList(t, "uses", fixture.edges("calls", "accesses", "type_ref", "instantiates"), []string{
    "user calls made",
    "user calls user.walk",
  })
}
