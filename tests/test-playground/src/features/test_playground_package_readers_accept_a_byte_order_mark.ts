import assert from "node:assert/strict";

import { unpackNpmTarball } from "../../../../packages/playground/src/npm/internal/npmRegistry";
import { createSandboxRequire } from "../../../../packages/playground/src/sandbox/createSandboxRequire";
import { createTarball } from "../internal/tarball";

/**
 * Verifies that the playground's installer and sandbox `require` read package
 * files that start with a UTF-8 byte order mark, as Node does.
 *
 * The playground stands in for Node in the browser. Node skips the mark in a
 * `package.json` and in a required `.json` module, but the playground parsed
 * them with `JSON.parse`, so a marked manifest lost its fields and a marked
 * JSON module threw.
 *
 * 1. Unpack a tarball whose `package.json` is marked and read its name and
 *    dependencies.
 * 2. Require a package whose marked manifest names its `main`, and a marked
 *    `.json` module, through the sandbox.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production unpackNpmTarball and createSandboxRequire on authored package files and asserts the manifest fields and required values.
 * @evidence contracts/testing.md#independent-expectations Node's handling of a leading mark in `package.json` and in a required `.json` module defines every expectation.
 * @evidence contracts/testing.md#distinguishing-cases A marked manifest in a tarball, a marked manifest whose `main` differs from the index fallback, and a marked JSON module. Unmarked manifests are owned by the other installer and sandbox tests.
 * @evidence contracts/testing.md#execution-ownership A unit test that calls repository source in-process on in-memory archives and packs.
 */
export async function test_playground_package_readers_accept_a_byte_order_mark(): Promise<void> {
  const bom = "\uFEFF";
  const unpacked = await unpackNpmTarball(
    createTarball([
      {
        path: "package/package.json",
        body: `${bom}${JSON.stringify({
          name: "marked",
          version: "1.0.0",
          dependencies: { dependency: "^1.0.0" },
        })}`,
      },
      { path: "package/index.js", body: "module.exports = true;\n" },
    ]),
    undefined,
  );
  assert.equal(unpacked.packageJson.name, "marked");
  assert.deepEqual(unpacked.packageJson.dependencies, {
    dependency: "^1.0.0",
  });

  const require = createSandboxRequire(
    {
      "marked/package.json": `${bom}${JSON.stringify({ main: "./main.cjs" })}`,
      "marked/main.cjs": "module.exports = 'main';",
      "marked/index.js": "module.exports = 'index';",
      "marked/data.json": `${bom}${JSON.stringify({ value: "data" })}`,
    },
    { console },
  );
  assert.equal(require("marked"), "main");
  assert.deepEqual(require("marked/data.json"), { value: "data" });
}
