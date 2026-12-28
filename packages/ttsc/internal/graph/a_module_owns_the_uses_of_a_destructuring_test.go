package graph

import "testing"

// TestAModuleOwnsTheUsesOfADestructuring verifies the calls, reads and types of a
// destructured initializer at the top of a file belong to its module
// (samchon/ttsc#4010).
//
//  1. Write one initializer behind an object pattern, an array pattern and a name.
//  2. Require its three relations of the module for the patterns, and of the
//     variable for the name.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over one authored Program, and the complete list of its calls, reads and type references is read.
// @evidence contracts/testing.md#independent-expectations Each relation is written in the fixture. A pattern declares no node, so what runs the statement is left, as for a statement without a declaration.
// @evidence contracts/testing.md#distinguishing-cases The object pattern also reads the property that it takes. The plain name must keep its relations and leave none to its module.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestAModuleOwnsTheUsesOfADestructuring(t *testing.T) {
  const uses = `import { make, seed, type Made } from "./source";
`
  fixture := buildSources(t, map[string]string{
    "source.ts": `export interface Made { size: number }
export declare function make(input: number): Made;
export const seed = 1;
`,
    "object.ts": uses + "export const { size } = make(seed) as Made;\n",
    "array.ts":  uses + "export const [first] = [make(seed) as Made];\n",
    "plain.ts":  uses + "export const made = make(seed) as Made;\n",
  })
  requireList(t, "uses", fixture.edges("calls", "accesses", "type_ref"), []string{
    "array.ts accesses seed",
    "array.ts calls make",
    "array.ts type_ref Made",
    "made accesses seed",
    "made calls make",
    "made type_ref Made",
    "make type_ref Made",
    "object.ts accesses Made.size",
    "object.ts accesses seed",
    "object.ts calls make",
    "object.ts type_ref Made",
  })
}
