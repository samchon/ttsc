import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { getEnvironmentData } from "node:worker_threads";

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
 * 1. Verify every declared entry in `pack.cjs` corresponds to an authored source
 *    file, and pack both root-level and nested entries in a temporary package
 *    so both `./pack.js` and `../pack.js` rewrites are verified without relying
 *    on pre-built checkout artifacts.
 * 2. Pack an authored package, load one module from its file and delete another
 *    one, then load the entry: the first is shared and the second is served.
 * 3. Compare a packed module's names, cycle, companions and thrown position with
 *    the authored text. Its separate file lost only the documentation, which
 *    each process that loads it kept in its heap (samchon/ttsc#2900). Require a
 *    dynamic import to be refused, since the pack cannot serve it.
 * 4. Remove the packed text and load the pack again, as a thread started later
 *    does: it takes the bytes that were read before. Install another version
 *    under the loaded entry. While its packed text is the old one, cut or not
 *    yet filled, no other thread gets those bytes. A thread started afterwards
 *    runs that version. Then remove the package: what the first entry loads
 *    afterwards is still of its own version.
 *
 * @evidence contracts/testing.md#behavioral-verification The production packer writes a temporary package (including both root-level and nested entries) that Node loads through its ordinary loader, and every declared entry maps to an authored source file.
 * @evidence contracts/testing.md#independent-expectations A module absent from disk can only come from the pack, and the authored module text decides each name, line and column.
 * @evidence contracts/testing.md#distinguishing-cases A module deleted from disk proves the pack serves it, a module loaded earlier from its file proves the pack does not instantiate it twice, and a file outside the pack proves the ordinary loader still answers. Unfinished texts are not shared, while the complete one is.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export; it owns its temporary package, starts no process, and never depends on pre-built `lib/` output in the checkout.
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

  assert.ok(ENTRIES.length > 0, "pack.cjs declares executable entries");
  for (const entry of ENTRIES) {
    assert.match(entry, /^lib\/.*\.js$/, `${entry} lies under lib/`);
    const source = path.join(
      packageRoot,
      "src",
      entry.slice("lib/".length).replace(/\.js$/, ".ts"),
    );
    assert.equal(
      fs.existsSync(source),
      true,
      `${entry} corresponds to authored source ${source}`,
    );
  }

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
      "exports.updated = () => require('../updated').value;",
      "exports.removed = () => require('../removed').value;",
    ]);
    // Behind text beyond ASCII, a place counted in characters misses its module.
    const lazy = (version: string) => {
      for (const file of ["updated", "removed"])
        write(`lib/${file}.js`, [
          '"use strict";',
          `exports.value = '${version}';`,
        ]);
    };
    lazy("first");
    const outer = write("lib/outer.js", [
      '"use strict";',
      "exports.early = 'outer';",
      "exports.inner = require('./nested');",
      "exports.companion = require('../companion.cjs').value;",
    ]);
    const documented = [
      '"use strict";',
      "/**",
      " * Documentation that no process keeps in its heap.",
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
      "//# sourceMappingURL=index.js.map",
    ];
    const nested = write("lib/nested/index.js", documented);
    const shared = write("lib/shared.js", [
      '"use strict";',
      "exports.id = {};",
    ]);
    const companion = [
      '"use strict";',
      "// Read in the repository.",
      "exports.value = 'companion';",
    ];
    write("companion.cjs", companion);
    write("outside.cjs", ['"use strict";', "exports.value = 'outside';"]);
    const rootEntry = write("lib/register.js", [
      '"use strict";',
      "exports.outer = require('./outer');",
    ]);
    const authored = fs.readFileSync(entry, "utf8").split("\n");

    pack(root, ["lib/launcher/entry.js", "lib/register.js"], ["companion.cjs"]);
    assert.equal(
      fs.readFileSync(rootEntry, "utf8").split("\n")[0],
      '"use strict"; require = require("./pack.js")(__filename);',
      "a root-level lib entry takes its modules from ./pack.js",
    );
    const written = fs.readFileSync(entry, "utf8").split("\n");
    assert.deepEqual(
      written.filter((line, index) => line !== authored[index]),
      ['"use strict"; require = require("../pack.js")(__filename);'],
    );
    assert.equal(written.length, authored.length);
    // Every thread parses `pack.js`, so the text of a module stands beside it.
    for (const [file, code, link] of [
      ["pack.js", false, false],
      ["pack.txt", true, false],
      ["nested/index.js", true, true],
    ] as const) {
      const text = fs.readFileSync(path.join(root, "lib", file), "utf8");
      assert.equal(text.includes("exports.seen = outer.early;"), code, file);
      assert.equal(text.includes("sourceMappingURL"), link, file);
      assert.equal(text.includes("Documentation"), false, file);
    }
    // The source map of the separate file still fits each line that stays.
    assert.deepEqual(
      fs.readFileSync(nested, "utf8").split("\n"),
      documented.map((line) =>
        /^(\/\*| \*|\/\/ The| {2}\/\/)/.test(line) ? "" : line,
      ),
    );
    assert.equal(
      fs.readFileSync(path.join(root, "companion.cjs"), "utf8"),
      companion.join("\n"),
      "a file of the repository stays as it is",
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
      removed(): string;
      resolved: string;
      shared: { id: object };
      updated(): string;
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
    fs.rmSync(path.join(root, "lib", "late.js"));

    // Every thread evaluates the pack for itself, with modules of its own.
    const forgetModules = () => {
      for (const file of Object.keys(require.cache))
        if (file.startsWith(root + path.sep)) delete require.cache[file];
    };
    const startThread = () => {
      forgetModules();
      return require(entry) as { updated(): string };
    };
    const text = path.join(root, "lib", "pack.txt");
    const old = fs.readFileSync(text);
    fs.rmSync(text);
    assert.equal(startThread().updated(), "first", "the bytes are shared");

    // What loads after an update or a removal is still of the version that runs.
    lazy("the version installed under it");
    fs.writeFileSync(entry, authored.join("\n"));
    fs.writeFileSync(nested, "");
    pack(root, ["lib/launcher/entry.js"], ["companion.cjs"]);
    // The installer has written the new `pack.js`, but not all of its text.
    const complete = fs.readFileSync(text);
    const places = complete.subarray(0, complete.indexOf("\n") + 1);
    const digest = /\)\(require, module, "([^"]+)"\);/.exec(
      fs.readFileSync(path.join(root, "lib", "pack.js"), "utf8"),
    )![1]!;
    const sharedText = () => getEnvironmentData(`ttsc/pack:${digest}`);
    for (const [state, bytes] of [
      ["the old text", old],
      ["a part of the text", places],
      [
        "a text not yet filled",
        Buffer.concat([places, Buffer.alloc(complete.length - places.length)]),
      ],
    ] as const) {
      fs.writeFileSync(text, bytes);
      try {
        startThread().updated();
      } catch {
        // This thread met an unfinished installation. Later ones must not.
      }
      assert.equal(sharedText(), undefined, `${state} was shared`);
    }
    fs.writeFileSync(text, complete);
    assert.equal(startThread().updated(), "the version installed under it");
    assert.notEqual(sharedText(), undefined);
    forgetModules();
    assert.equal(loaded.updated(), "first");
    fs.rmSync(root, { recursive: true });
    assert.equal(loaded.removed(), "first");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
