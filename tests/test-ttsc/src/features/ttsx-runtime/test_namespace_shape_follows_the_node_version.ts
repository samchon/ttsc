import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import { RuntimeLoaderCapabilities } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeLoaderCapabilities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the Node version alone tells whether an imported CommonJS
 * module carries `module.exports` in its namespace.
 *
 * The runtime used to ask by a `require` of an ES module with a default export.
 * Node builds a facade for such a module and could abort there, in any process
 * of any program.
 *
 * 1. Ask for versions on both sides of the documented one.
 * 2. Import an empty CommonJS module and compare what the running Node gives.
 *
 * @evidence contracts/testing.md#distinguishing-cases Rows on both sides of 23.0.0 have opposite answers, so an answer taken from the running Node fails one of them.
 * @evidence contracts/testing.md#independent-expectations Node's documented history gives the rows, and Node's own namespace gives the last answer.
 * @evidence contracts/testing.md#behavioral-verification The product's function is called, and a real import shows the shape it promises.
 * @evidence contracts/testing.md#execution-ownership A unit case of the test-ttsc runner: no process or thread starts, and the runner removes the directory.
 */
export async function test_namespace_shape_follows_the_node_version(): Promise<void> {
  for (const [version, carries] of [
    ["22.15.0", false],
    ["22.99.1", false],
    ["23.0.0", true],
    ["24.24.0", true],
    ["100.0.0", true],
  ] as const)
    assert.equal(
      RuntimeLoaderCapabilities.commonJsNamespaceCarriesModuleExports(version),
      carries,
      version,
    );

  const file = path.join(TestProject.tmpdir("namespace-shape-"), "empty.cjs");
  fs.writeFileSync(file, "");
  assert.equal(
    RuntimeLoaderCapabilities.commonJsNamespaceCarriesModuleExports(),
    Object.hasOwn(await import(pathToFileURL(file).href), "module.exports"),
    `Node ${process.versions.node}`,
  );
}
