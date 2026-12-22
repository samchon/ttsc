import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { packageBuildLabel } from "../../../../../packages/ttsc/src/plugin/internal/source/packageBuildLabel";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that an installed package a patch tool marked runs its separate
 * files, and that an unmarked one keeps its pack but for the edited modules.
 *
 * The executables start from one packed copy of every module. A consumer who
 * patched a separate file changed nothing and was not told (samchon/ttsc#2522).
 *
 * 1. Pack one package per install layout, then edit a separate file of each.
 * 2. Load the entry: only a marked package runs the edit, also in a module that
 *    another module loads.
 * 3. Take the label that stored records carry around the edit: it moves exactly
 *    where the edit runs, so no patched ttsc serves the unpatched one's builds.
 * 4. Edit, touch and remove one file of a package without a mark: the edited text
 *    runs, and every other module still comes from the pack.
 *
 * @evidence contracts/testing.md#distinguishing-cases Each tool's mark stands alone, beside names and folders that only resemble one.
 * @evidence contracts/testing.md#independent-expectations The edited text decides which copy ran.
 * @evidence contracts/testing.md#behavioral-verification The production packer writes each package, and Node loads it through its ordinary loader.
 * @evidence contracts/testing.md#execution-ownership A unit case of the test-ttsc runner: no process starts, and the runner removes the packages.
 */
export function test_a_patched_package_runs_its_separate_files(): void {
  const require = createRequire(import.meta.url);
  const { pack } = require(
    fileURLToPath(
      new URL("../../../../../packages/ttsc/build/pack.cjs", import.meta.url),
    ),
  ) as {
    pack(
      root: string,
      entries: readonly string[],
      companions: readonly string[],
    ): void;
  };
  const parent = TestProject.physicalPath(TestProject.tmpdir("ttsc-patched-"));
  const rows: readonly (readonly [
    place: string,
    mark: string | undefined,
    expected: string,
    text?: string,
  ])[] = [
    ["node_modules/ttsc", undefined, "packed"],
    [".pnpm/ttsc@1.0.0/node_modules/ttsc", ".patch-note", "packed"],
    [".pnpm/ttsc@1.0.0_patch_hash=0a1b/node_modules/ttsc", undefined, "edited"],
    [
      ".pnpm/ttsc@1.0.0_patch_hash=0a1b_typescript@7.1.0/node_modules/ttsc",
      undefined,
      "edited",
    ],
    ["unplugged/ttsc-npm-1.0.0-0a1b/node_modules/ttsc", undefined, "packed"],
    ["unplugged/ttsc-patch-0a1b/node_modules/ttsc", undefined, "edited"],
    ["package/ttsc", ".patch-package.json", "edited"],
    ["bun/ttsc", ".bun-tag-0a1b", "edited"],
    ["hand/ttsc", ".patched", "edited"],
    // `patch-package` and pnpm's hoisted linker leave only the patch file.
    ...[
      ["ttsc+1.0.0.patch", "edited"],
      ["ttsc+1.0.0+001+first.dev.patch", "edited"],
      ["a++ttsc+1.0.0.patch", "edited"],
      ["ttsc@1.0.0.patch", "edited"],
      ["ttsc.patch", "edited"],
      ["@ttsc+lint+1.0.0.patch", "packed"],
      ["ttsc-x+1.0.0.patch", "packed"],
      ["ttsc+1.0.0.md", "packed"],
    ].map(
      ([name, expected], index) =>
        [
          `patches-${index}/node_modules/ttsc`,
          `../../patches/${name}`,
          expected!,
        ] as const,
    ),
    // Another project's folder of that name says nothing about this package.
    [
      "beside/packages/a/node_modules/ttsc",
      "../../../../patches/ttsc.patch",
      "packed",
    ],
    ["file/node_modules/ttsc", "../../patches", "packed"],
    // Yarn's `node-modules` linker marks only the state file of the project.
    [
      "yarn/node_modules/ttsc",
      "../.yarn-state.yml",
      "packed",
      '__metadata:\n  version: 1\n\n"a@patch:ttsc@patch:1":\n\n"ttsc@npm:1.0.0":\n',
    ],
    [
      "yarn-patched/packages/a/node_modules/ttsc",
      "../../../../node_modules/.yarn-state.yml",
      "edited",
      '__metadata:\n  version: 1\n\n"ttsc@patch:ttsc@npm%3A1.0.0#~/a.patch":\n',
    ],
  ];
  for (const [place, mark, expected, text = ""] of rows) {
    const root = path.join(parent, place);
    const write = (name: string, text: string): string => {
      const file = path.join(root, name);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, `"use strict";\n${text}\n`);
      return file;
    };
    const entry = write(
      "lib/launcher/entry.js",
      'exports.value = require("../outer").value;',
    );
    write("lib/outer.js", 'exports.value = require("./inner").value;');
    write("lib/inner.js", 'exports.value = "packed";');
    pack(root, ["lib/launcher/entry.js"], []);
    if (mark !== undefined) {
      fs.mkdirSync(path.dirname(path.join(root, mark)), { recursive: true });
      fs.writeFileSync(path.join(root, mark), text);
    }
    fs.writeFileSync(
      path.join(root, "package.json"),
      JSON.stringify({ name: "ttsc", version: "1.2.3" }),
    );
    const before = packageBuildLabel(root);
    assert.equal(packageBuildLabel(root), before);
    // An edit of equal length and time shows in nothing but its content, which
    // an unmarked package does not read.
    const { mtime } = fs.statSync(path.join(root, "lib/pack.js"));
    fs.utimesSync(
      write("lib/inner.js", 'exports.value = "edited";'),
      mtime,
      mtime,
    );
    assert.deepEqual(require(entry), { value: expected }, `${place} ${mark}`);
    // The code that runs names what it stores (samchon/ttsc#2625).
    const after = packageBuildLabel(root);
    if (expected === "packed")
      assert.deepEqual([before, after], ["1.2.3", "1.2.3"], place);
    else {
      assert.match(before, /^1\.2\.3\+patched\.[0-9a-f]{64}$/, place);
      assert.match(after, /^1\.2\.3\+patched\.[0-9a-f]{64}$/, place);
      assert.notEqual(after, before, place);
    }
  }

  // Without a mark, each module is asked for its own file (samchon/ttsc#2483).
  for (const [name, seconds, text, expected] of [
    ["untouched", 0, undefined, ["first", "packed", "last"]],
    ["written-late", 60, undefined, ["first", "packed", "last"]],
    ["written-early", -60, undefined, ["first", "packed", "last"]],
    ["longer", 0, "edited by hand", ["first", "edited by hand", "file"]],
    ["longer-early", -60, "edited by hand", ["first", "edited by hand", "file"]],
    ["same-length-late", 60, "edited", ["first", "edited", "file"]],
    ["removed", 0, null, ["first", "packed", "last"]],
  ] as const) {
    const root = path.join(parent, "unmarked", name);
    const write = (file: string, body: string): string => {
      const location = path.join(root, file);
      fs.mkdirSync(path.dirname(location), { recursive: true });
      fs.writeFileSync(location, `"use strict";\n${body}\n`);
      return location;
    };
    // Only a separate file still has its comment, so the text tells the copy.
    const copy = (packed: string): string =>
      `String(() => {\n// comment\n}).includes("comment") ? "file" : "${packed}"`;
    const inner = (value: string): string =>
      `exports.values = ["${value}", require("./last").value];`;
    const entry = write(
      "lib/launcher/entry.js",
      'exports.values = [require("../first").value, ...require("../inner").values];',
    );
    write("lib/first.js", `exports.value = ${copy("first")};`);
    write("lib/last.js", `exports.value = ${copy("last")};`);
    const file = write("lib/inner.js", inner("packed"));
    pack(root, ["lib/launcher/entry.js"], []);
    const written = fs.statSync(path.join(root, "lib/pack.js")).mtimeMs / 1_000;
    if (text === null) fs.rmSync(file);
    else {
      if (text !== undefined) write("lib/inner.js", inner(text));
      fs.utimesSync(file, written + seconds, written + seconds);
    }
    assert.deepEqual(require(entry), { values: expected }, name);
  }
}
