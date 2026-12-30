import assert from "node:assert/strict";

import { createSandboxRequire } from "../../../../packages/playground/src/sandbox/createSandboxRequire";

/**
 * Verifies a request that ends in a slash or in dots loads a directory, and an
 * extension is guessed in the order of Node.js.
 *
 * `require("..")` and `require("punycode/")` were not available, and `./foo/`
 * loaded `foo.js` (samchon/ttsc#3622).
 *
 * 1. Require directories by dots, by a trailing slash and through a manifest.
 * 2. Require the same names without the slash, and require the file.
 * 3. Require a name that several extensions complete.
 * 4. Require a file with a trailing slash, and a path that a package hides, and
 *    require a refusal.
 *
 * @evidence contracts/testing.md#behavioral-verification The sandbox require evaluates packed modules, and each returns a literal that names its file.
 * @evidence contracts/testing.md#independent-expectations The modules documentation of Node.js gives the steps LOAD_AS_FILE, LOAD_AS_DIRECTORY and the order .js before .json; its loader skips the file step for a trailing slash.
 * @evidence contracts/testing.md#distinguishing-cases Each directory has a file of the same name beside it, so a wrong choice returns another literal; a file with a slash and an `exports` map have no directory to load.
 * @evidence contracts/testing.md#execution-ownership An in-memory pack is evaluated in the unit process; no package is installed.
 */
export const test_create_sandbox_require_resolves_directories_like_node =
  () => {
    const file = (name: string): string =>
      `module.exports = ${JSON.stringify(name)};`;
    const load = createSandboxRequire(
      {
        "main/package.json": JSON.stringify({ main: "./lib/entry.js" }),
        "main/lib/entry.js": [
          "const of = (name) => {",
          "  try { return require(name); } catch { return null; }",
          "};",
          "module.exports = {};",
          'for (const name of ["./sub/dots", "./foo", "./foo/", "./foo/.",',
          '  "./data", "./index-data", "./only/", "punycode/", "punycode",',
          '  "punycode/lib/", "punycode/lib", "closed/"])',
          "  module.exports[name] = of(name);",
        ].join("\n"),
        "main/lib/index.js": file("lib index"),
        "main/lib.js": file("lib file"),
        "main/lib/sub.js": file("sub file"),
        "main/lib/sub/index.js": file("sub index"),
        "main/lib/sub/dots.js":
          'module.exports = [require("."), require(".."), require("./")];',
        "main/lib/foo.js": file("foo file"),
        "main/lib/foo/index.js": file("foo index"),
        "main/lib/data.cjs": file("data cjs"),
        "main/lib/data.json": JSON.stringify("data json"),
        "main/lib/index-data/index.cjs": file("index cjs"),
        "main/lib/index-data/index.json": JSON.stringify("index json"),
        "main/lib/only.js": file("only file"),
        "punycode/package.json": JSON.stringify({ main: "punycode.js" }),
        "punycode/punycode.js": file("punycode main"),
        "punycode/lib.js": file("punycode lib file"),
        "punycode/lib/index.js": file("punycode lib index"),
        "closed/package.json": JSON.stringify({ exports: "./main.js" }),
        "closed/main.js": file("closed main"),
      },
      { console },
    );
    assert.deepEqual(
      load("main"),
      {
        "./sub/dots": ["sub index", "lib index", "sub index"],
        "./foo": "foo file",
        "./foo/": "foo index",
        "./foo/.": "foo index",
        "./data": "data json",
        "./index-data": "index json",
        "./only/": null,
        "punycode/": "punycode main",
        punycode: "punycode main",
        "punycode/lib/": "punycode lib index",
        "punycode/lib": "punycode lib file",
        "closed/": null,
      },
      "modules that the requests load",
    );
  };
