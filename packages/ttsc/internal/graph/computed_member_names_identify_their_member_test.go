package graph

import (
  "strconv"
  "strings"
  "testing"
)

// TestComputedMemberNamesIdentifyTheirMember verifies each member with a
// computed name has a node of its own, named as the source writes it
// (samchon/ttsc#3773).
//
// The compiler gives all of them one internal name. Taken as the identity, it
// made one node of two methods, which then called what only the other one
// calls.
//
//  1. Declare members named by two symbols, by a literal in parentheses and by a
//     private name, and an enum member with a computed name.
//  2. Require one node for each, with its own calls.
//  3. Require the public identity of the file to hold these ids, not a number of
//     the Program.
//
// @evidence contracts/testing.md#behavioral-verification Build and PublicMemberIdentities run over one authored Program. Names, calls and ids are read.
// @evidence contracts/testing.md#independent-expectations Every name is the text between the brackets of the fixture, or the value of the literal there.
// @evidence contracts/testing.md#distinguishing-cases Two dynamic names in one class call different functions. A literal name is no dynamic one, and an ordinary member keeps its name.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestComputedMemberNamesIdentifyTheirMember(t *testing.T) {
  fixture := buildSources(t, map[string]string{"main.ts": `declare const left: unique symbol;
declare const right: unique symbol;
function first(): void {}
function second(): void {}
function third(): void {}
export class Box {
  [left](): void { first(); }
  [right](): void { second(); }
  [("literal")](): void { third(); }
  #hidden = 1;
  plain(): number { return this.#hidden; }
}
export enum Keyed { [first] = 1 }
`})
  requireList(t, "calls", fixture.edges("calls"), []string{
    "Box.[left] calls first",
    "Box.[right] calls second",
    "Box.literal calls third",
  })
  requireList(t, "accesses", fixture.edges("accesses"), []string{
    "Box.[left] accesses left",
    "Box.[right] accesses right",
    "Box.plain accesses Box.#hidden",
    "Keyed accesses first",
  })
  identities := PublicMemberIdentities(fixture.prog, sourceFile(t, fixture.prog, "main.ts"))
  for _, name := range []string{"Box.[left]", "Box.[right]", "Box.plain"} {
    if id := fixture.id(t, "main.ts", name, NodeMethod); !strings.Contains(identities, strconv.Quote(id)) {
      t.Errorf("the public identity does not name %s:\n%s", id, identities)
    }
  }
  keyed := fixture.graph.Nodes[fixture.id(t, "main.ts", "Keyed", NodeEnum)]
  if keyed == nil || len(keyed.EnumMembers) != 1 || keyed.EnumMembers[0].Name != "[first]" {
    t.Errorf("the enum is %+v, want one member [first]", keyed)
  }
}
