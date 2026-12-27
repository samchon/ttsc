import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an output file cannot also be a directory (samchon/ttsc#3099).
 *
 * 1. Place a file above another output in both orders.
 * 2. Require inspection and extraction to fail before any writes.
 * 3. Extract a similar prefix and two siblings, including an empty file.
 *
 * @evidence contracts/testing.md#behavioral-verification The real writer creates valid checksums for the inspector and extractor.
 * @evidence contracts/testing.md#independent-expectations An ordinary directory cannot also hold the bytes of an output file.
 * @evidence contracts/testing.md#distinguishing-cases Immediate and distant ancestors conflict in either order. Similar text within a component does not.
 * @evidence contracts/testing.md#execution-ownership Only the unit's temporary files are opened. No program is started.
 */
export function test_runtimeemitbundle_separates_files_from_directories(): void {
  const root = TestProject.tmpdir("ttsx-output-directories-");
  const run = path.join(root, "run");
  fs.mkdirSync(run);
  let next = 0;
  for (const child of ["main.js", path.join("deep", "main.js")]) {
    for (const reverse of [false, true]) {
      const file = path.join(root, `case-${next++}`);
      const rows: [string, Buffer][] = [
        ["lib", Buffer.alloc(0)],
        [path.join("lib", child), Buffer.from("x")],
      ];
      RuntimeEmitBundle.archive(file, reverse ? rows.reverse() : rows, "owner");
      assert.throws(
        () => RuntimeEmitBundle.inspect(file),
        /bundle population/,
        "file used as a directory",
      );
      const written: string[] = [];
      assert.throws(
        () => RuntimeEmitBundle.extract(file, run, written),
        /bundle population/,
      );
      assert.deepEqual(written, []);
      assert.deepEqual(fs.readdirSync(run), []);
    }
  }
  const document = path.join(root, "valid");
  const names = ["lib", path.join("library", "a"), path.join("library", "b")];
  RuntimeEmitBundle.archive(
    document,
    names.map((name, i) => [name, Buffer.alloc(i)]),
    "owner",
  );
  const written: string[] = [];
  RuntimeEmitBundle.extract(document, run, written);
  assert.deepEqual(
    written,
    names.map((name) => path.join(run, name)),
  );
  assert.deepEqual(
    written.map((file) => fs.statSync(file).size),
    [0, 1, 2],
  );
}
