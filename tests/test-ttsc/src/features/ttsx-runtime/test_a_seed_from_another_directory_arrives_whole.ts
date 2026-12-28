import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the outputs of an earlier build arrive whole in another directory,
 * with every source named from there, or not at all.
 *
 * The compiler keeps the outputs that its build info names. One that is missing
 * would stay unwritten, and a source named from the old directory would read as
 * another file.
 *
 * 1. Seed outputs beside a link, which is no output, and require nothing.
 * 2. Seed nested outputs, and read the names of the sources from their new place.
 * 3. Seed outputs without their build info, from a directory and from a document,
 *    and require nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained seed operation copies real files, and the case reads what arrived.
 * @evidence contracts/testing.md#independent-expectations The outputs and the names of the sources are authored, and the expected names follow from the two directories by hand.
 * @evidence contracts/testing.md#distinguishing-cases A linked and a plain tree, a source above and one inside the target, and outputs with and without a build info differ.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one temporary tree; no compiler runs.
 */
export function test_a_seed_from_another_directory_arrives_whole(): void {
  const root = TestProject.tmpdir("seed-elsewhere-");
  const info = RuntimeIncrementalState.BUILD_INFO_FILENAME;
  const parked = path.join(root, "parked");
  const emit = path.join(root, "deep", "emit");
  fs.mkdirSync(parked);
  fs.mkdirSync(emit, { recursive: true });
  const adopt = () =>
    RuntimeIncrementalState.seedEmitDir({
      targetEmitDir: emit,
      sourceEmitDir: parked,
      relocatedEmittedSources: {},
      fromDirectory: parked,
    });
  fs.writeFileSync(
    path.join(parked, info),
    JSON.stringify({ fileNames: ["../src/a.ts", "../deep/emit/own.ts"] }),
  );
  fs.symlinkSync(root, path.join(parked, "linked"), "junction");
  assert.equal(adopt(), undefined, "a link is no output");
  assert.deepEqual(fs.readdirSync(emit), []);
  fs.unlinkSync(path.join(parked, "linked"));

  fs.mkdirSync(path.join(parked, "sub"));
  fs.writeFileSync(path.join(parked, "sub", "out.js"), "2");
  assert.deepEqual(
    [...adopt()!.seededFiles].sort(),
    [info, path.join("sub", "out.js")].sort(),
  );
  assert.equal(fs.readFileSync(path.join(emit, "sub", "out.js"), "utf8"), "2");
  // A bare name would read as a library.
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(emit, info), "utf8")).fileNames,
    ["../../src/a.ts", "./own.ts"],
  );

  fs.rmSync(emit, { recursive: true });
  fs.mkdirSync(emit);
  fs.unlinkSync(path.join(parked, info));
  assert.equal(adopt(), undefined);
  const bare = path.join(root, "bare");
  RuntimeEmitBundle.archive(bare, [["out.js", Buffer.from("1")]], "record");
  assert.equal(
    RuntimeIncrementalState.seedEmitDir({
      targetEmitDir: emit,
      sourceEmitDir: emit,
      relocatedEmittedSources: {},
      fromBundle: { file: bare, annex: "record" },
    }),
    undefined,
  );
  assert.deepEqual(fs.readdirSync(emit), []);
}
