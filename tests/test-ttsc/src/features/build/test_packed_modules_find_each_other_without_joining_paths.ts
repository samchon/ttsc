import assert from "node:assert/strict";
import fs from "node:fs";
import NativeModule, { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verifies a packed module finds the modules its text names without joining a
 * path, and finds every other one while it runs.
 *
 * Each `ttsc`, `ttsx` and `ttscserver` start joined and split the path of every
 * `require` of some 300 modules, in the main thread and in each worker. That
 * took several MiB of its memory (samchon/ttsc#2896). The packer knows every
 * packed module, so it writes the answers beside the text.
 *
 * 1. Pack an authored package whose modules name each other in every way Node
 *    accepts: with and without the extension, a folder, a parent folder, a file
 *    beside a folder of the same name, and in a cycle.
 * 2. Load it through the production loader with a path module that notes each
 *    join: only the request of the entry, which is not packed, is joined.
 * 3. Ask for a module by a request that no text holds: it is joined and found, and
 *    is the same instance. A missing module, and a package named like a member
 *    of every object, are refused by Node.
 *
 * @evidence contracts/testing.md#behavioral-verification The production packer writes the package and the production loader runs it.
 * @evidence contracts/testing.md#independent-expectations Each authored module names itself, and Node's own rules for a `require` decide which name is expected.
 * @evidence contracts/testing.md#distinguishing-cases A computed request beside a written one of the same module proves that both ways reach one instance, and that joined paths are counted at all.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export; it owns its temporary package and its module cache, and starts no process.
 */
export function test_packed_modules_find_each_other_without_joining_paths(): void {
  const { load, pack } = createRequire(import.meta.url)(
    fileURLToPath(
      new URL("../../../../../packages/ttsc/build/pack.cjs", import.meta.url),
    ),
  ) as {
    load(
      native: NodeJS.Require,
      owner: NodeModule,
      digest: string,
    ): (filename: string) => (request: string) => unknown;
    pack(
      root: string,
      entries: readonly string[],
      companions: readonly string[],
    ): void;
  };
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-links-")),
  );
  try {
    const write = (file: string, text: string): string => {
      const location = path.join(root, file);
      fs.mkdirSync(path.dirname(location), { recursive: true });
      fs.writeFileSync(location, `"use strict";\n${text}\n`);
      return location;
    };
    const entry = write("lib/entry.js", "");
    write(
      "lib/outer.js",
      [
        "exports.name = 'outer';",
        "exports.found = [",
        "  require('./file'),",
        "  require('./file.js'),",
        "  require('./folder'),",
        "  require('./both'),",
        "  require('./both/index'),",
        "  require('../companion.cjs'),",
        "  require('./folder/inner'),",
        "].map((module) => module.name);",
        "exports.platform = require('node:os').platform();",
        "exports.ask = (request) => require(request);",
      ].join("\n"),
    );
    write("lib/file.js", "exports.name = 'file';");
    write("lib/folder/index.js", "exports.name = 'folder';");
    write(
      "lib/folder/inner.js",
      "exports.name = `inner of ${require('../outer').name}`;",
    );
    write("lib/both.js", "exports.name = 'both, the file';");
    write("lib/both/index.js", "exports.name = 'both, the folder';");
    write("companion.cjs", "exports.name = 'companion';");
    pack(root, ["lib/entry.js"], ["companion.cjs"]);

    const joined: string[] = [];
    const filename = path.join(root, "lib", "pack.js");
    const node = createRequire(filename);
    const noted = {
      ...path,
      resolve: (...parts: string[]): string => {
        joined.push(parts.at(-1)!);
        return path.resolve(...parts);
      },
    };
    const native = Object.assign(
      (request: string): unknown =>
        request === "node:path" ? noted : node(request),
      {
        cache: {},
        extensions: node.extensions,
        main: undefined,
        resolve: node.resolve,
      },
    ) as NodeJS.Require;
    const owner = Object.assign(new NativeModule(filename), { filename });
    // No digest that the text ends with, so no other thread is given it.
    const requireFrom = load(native, owner, "of no text");
    const outer = requireFrom(entry)("./outer") as {
      ask(request: string): { name: string };
      found: string[];
      platform: string;
    };
    assert.deepEqual(outer.found, [
      "file",
      "file",
      "folder",
      "both, the file",
      "both, the folder",
      "companion",
      "inner of outer",
    ]);
    assert.equal(outer.platform, os.platform());
    assert.deepEqual(joined, ["./outer"]);

    assert.equal(outer.ask("./folder/../outer"), outer);
    assert.deepEqual(joined, ["./outer", "./folder/../outer"]);
    for (const missing of ["./missing", "toString"])
      assert.throws(() => outer.ask(missing), { code: "MODULE_NOT_FOUND" });
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
