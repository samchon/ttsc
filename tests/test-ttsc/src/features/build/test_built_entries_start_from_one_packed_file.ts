import assert from "node:assert/strict";
import childProcess from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

/**
 * Verifies each executable entry of the built package reads one packed file
 * besides itself, and that a packed module behaves like its separate file.
 *
 * Every `ttsc`, `ttsx` and `ttscserver` start, every preload of a program and
 * every worker thread read and compiled up to 300 small files before any work
 * (samchon/ttsc#2199). The pack replaces those reads. It must keep what a
 * module can observe of itself: its filename, its line and column in a stack
 * trace, its cycles and its single instance.
 *
 * 1. Load every entry of the built package in one child that counts the package's
 *    module files each entry reads: at most the entry and the pack.
 * 2. Pack an authored package, load one module from its file and delete another
 *    one, then load the entry: the first is shared and the second is served.
 * 3. Compare a packed module's names, cycle, companions and thrown position with
 *    the authored text.
 * 4. Require a dynamic import to be refused, since the pack cannot serve it.
 *
 * @evidence contracts/testing.md#behavioral-verification The shipped entries run in a real Node process, and the production packer writes a package that Node loads through its ordinary loader.
 * @evidence contracts/testing.md#independent-expectations Node's own load hook counts the files, and the authored module text decides each name, line and column.
 * @evidence contracts/testing.md#distinguishing-cases A module deleted from disk proves the pack serves it, a module loaded earlier from its file proves the pack does not instantiate it twice, and a file outside the pack proves the ordinary loader still answers.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export; it owns its temporary package and joins its one child, while the built package is only read.
 */
export function test_built_entries_start_from_one_packed_file(): void {
  const packageRoot = fs.realpathSync.native(
    fileURLToPath(new URL("../../../../../packages/ttsc", import.meta.url)),
  );
  const require = createRequire(import.meta.url);
  const { ENTRIES, pack } = require(
    path.join(packageRoot, "build", "pack.cjs"),
  ) as {
    ENTRIES: readonly string[];
    pack(
      root: string,
      entries: readonly string[],
      companions: readonly string[],
    ): void;
  };

  const child = childProcess.spawnSync(
    process.execPath,
    ["-e", COUNT, packageRoot, ...ENTRIES],
    {
      cwd: packageRoot,
      encoding: "utf8",
      env: { ...process.env, NODE_OPTIONS: "" },
      windowsHide: true,
    },
  );
  const report = child.stdout
    .split("\n")
    .find((line) => line.startsWith("READS "));
  assert.ok(report, `${child.stdout}\n${child.stderr}`);
  const reads = JSON.parse(report.slice("READS ".length)) as Record<
    string,
    string[]
  >;
  assert.deepEqual(
    reads,
    Object.fromEntries(ENTRIES.map((entry) => [entry, [entry, "lib/pack.js"]])),
  );

  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-pack-")),
  );
  try {
    const write = (file: string, lines: readonly string[]) => {
      const location = path.join(root, file);
      fs.mkdirSync(path.dirname(location), { recursive: true });
      fs.writeFileSync(location, lines.join("\n"));
      return location;
    };
    const entry = write("lib/launcher/entry.js", [
      "#!/usr/bin/env node",
      '"use strict";',
      "exports.outer = require('../outer');",
      "exports.shared = require('../shared.js');",
      "exports.outside = require('../../outside.cjs');",
      "exports.resolved = require.resolve('../outer');",
      "exports.line = new Error('entry').stack.split('\\n')[1];",
    ]);
    const outer = write("lib/outer.js", [
      '"use strict";',
      "exports.early = 'outer';",
      "exports.inner = require('./nested');",
      "exports.companion = require('../companion.cjs').value;",
    ]);
    const nested = write("lib/nested/index.js", [
      '"use strict";',
      "/**",
      " * Documentation the pack leaves out.",
      " */",
      "const outer = require('../outer'); /* kept: it shares its line */",
      "exports.seen = outer.early;",
      "exports.names = [__filename, __dirname, module.filename];",
      "// The text below is no comment.",
      "exports.text = `",
      "// é 한",
      "`;",
      "  // indented",
      "exports.fail = () => { throw new Error('nested'); };",
    ]);
    const shared = write("lib/shared.js", [
      '"use strict";',
      "exports.id = {};",
    ]);
    write("companion.cjs", ['"use strict";', "exports.value = 'companion';"]);
    write("outside.cjs", ['"use strict";', "exports.value = 'outside';"]);
    const authored = fs.readFileSync(entry, "utf8").split("\n");

    pack(root, ["lib/launcher/entry.js"], ["companion.cjs"]);
    const written = fs.readFileSync(entry, "utf8").split("\n");
    assert.deepEqual(
      written.filter((line, index) => line !== authored[index]),
      ['"use strict"; require = require("../pack.js")(__filename);'],
    );
    assert.equal(written.length, authored.length);
    assert.doesNotMatch(
      fs.readFileSync(path.join(root, "lib", "pack.js"), "utf8"),
      /Documentation the pack leaves out/,
    );

    const fromFile = require(shared) as { id: object };
    fs.rmSync(nested);
    const loaded = require(entry) as {
      line: string;
      outer: {
        companion: string;
        inner: {
          fail(): never;
          names: string[];
          seen: string;
          text: string;
        };
      };
      outside: { value: string };
      resolved: string;
      shared: { id: object };
    };
    const { inner } = loaded.outer;
    assert.equal(loaded.shared, fromFile);
    assert.equal(require(outer), loaded.outer);
    assert.equal(loaded.resolved, outer);
    assert.equal(loaded.outside.value, "outside");
    assert.equal(loaded.outer.companion, "companion");
    assert.equal(inner.seen, "outer");
    assert.deepEqual(inner.names, [nested, path.dirname(nested), nested]);
    assert.equal(inner.text, "\n// é 한\n");
    assert.ok(loaded.line.includes(`${entry}:7:`), loaded.line);
    assert.throws(inner.fail, (error: Error) => {
      assert.ok(error.stack?.includes(`${nested}:13:30`), error.stack);
      return true;
    });

    write("lib/late.js", [
      '"use strict";',
      "exports.late = () => import('x');",
    ]);
    assert.throws(() => pack(root, [], []), /lib\/late\.js uses import\(\)/);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

/**
 * Loads each entry in turn and prints the package's module files it reads.
 *
 * The module cache is emptied between two entries, so each one starts cold. A
 * worker entry finds no message port here and may throw once it is loaded. The
 * hooks of a preload would serve later loads, so those entries come last.
 */
const COUNT = `
const fs = require("node:fs");
const { registerHooks } = require("node:module");
const path = require("node:path");
const { fileURLToPath } = require("node:url");
const [root, ...entries] = process.argv.slice(1);
// The hook preload imports this module only to observe the running loader.
const PROBE = "lib/launcher/internal/runtime/interopProbe.js";
const reads = {};
let current;
registerHooks({
  load(url, context, nextLoad) {
    const file = url.startsWith("file:") ? fileURLToPath(url) : "";
    const relative = path.relative(root, file).split(path.sep).join("/");
    if (relative !== PROBE && /\\.c?js$/.test(relative) && !relative.startsWith(".."))
      reads[current].push(relative);
    return nextLoad(url, context);
  },
});
process.on("exit", () => {
  process.exitCode = 0;
  fs.writeSync(1, "\\nREADS " + JSON.stringify(reads) + "\\n");
});
const hooked = (entry) => /register|HookPreload|Prebuild/.test(entry);
for (const entry of [...entries].sort((x, y) => hooked(x) - hooked(y))) {
  current = entry;
  reads[entry] = [];
  for (const file of Object.keys(require.cache)) delete require.cache[file];
  const location = path.join(root, entry);
  // The prebuild process follows the parent it is given.
  const argument = entry.includes("Prebuild") ? process.ppid : "--version";
  process.argv = [process.execPath, location, String(argument)];
  try { require(location); } catch {}
}
`;
