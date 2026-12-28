package graph

import "testing"

// TestExportEdgesReachDeclaredNodesOnly verifies a module exports the node an
// export resolves to, and nothing for an export without one.
//
//  1. Export a static method as the default, and export it again elsewhere.
//  2. Export an object literal, a destructured binding and a name its module
//     does not have.
//  3. Require the method below both modules, and no other edge.
//
// @evidence contracts/testing.md#behavioral-verification Build runs over three authored modules, and the complete list of their export edges is read.
// @evidence contracts/testing.md#independent-expectations Only the method is a declaration the graph has a node for. The compiler reports the absent name.
// @evidence contracts/testing.md#distinguishing-cases A method is named below its class, so a lookup by the plain name misses it. The three others resolve to a symbol without a node.
// @evidence contracts/testing.md#execution-ownership The Program is loaded and closed in this process, in the test's temporary directory.
func TestExportEdgesReachDeclaredNodesOnly(t *testing.T) {
  fixture := buildSources(t, map[string]string{
    "service.ts": "class Service { static run(): void {} }\nexport default Service.run;\n",
    "value.ts":   "export default { size: 1 };\n",
    "main.ts": `export { default as run, gone } from "./service";
export const { size } = { size: 1 };
`,
  })
  requireList(t, "exports", fixture.edges("exports"), []string{
    "main.ts exports Service.run",
    "service.ts exports Service.run",
  })
}
