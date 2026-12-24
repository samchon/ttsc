import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a failed seed removes its own files and preserves prior outputs.
 *
 * 1. Damage the second body so extraction fails after writing build info.
 * 2. Try to seed from a parked generation over existing build info.
 * 3. Remove the conflict and retry the same generation.
 * 4. Seed another directory: nested outputs arrive, sources are named from there,
 *    and a link or a missing build info leaves nothing.
 *
 * @evidence contracts/testing.md#behavioral-verification Real archive and incremental seed operations run in private directories.
 * @evidence contracts/testing.md#independent-expectations The destination starts empty, then owns a known string that a rejected seed must preserve.
 * @evidence contracts/testing.md#distinguishing-cases A damaged second output requires rollback while a collision forbids deleting the occupant. A clean retry must succeed.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the temporary tree and the test runs without a compiler.
 */
export function test_runtimeemitbundle_rolls_back_only_owned_files(): void {
  const root = TestProject.tmpdir("restore-ownership-");
  const document = path.join(root, "archive");
  const info = RuntimeIncrementalState.BUILD_INFO_FILENAME;
  RuntimeEmitBundle.archive(
    document,
    [
      [info, Buffer.from("{}")],
      ["out.js", Buffer.from("1")],
    ],
    "record",
  );
  const target = path.join(root, "target");
  fs.mkdirSync(target);
  const seed = {
    targetEmitDir: target,
    sourceEmitDir: target,
    relocatedEmittedSources: {},
  };
  const bytes = fs.readFileSync(document);
  bytes[bytes.length - 1] = 0;
  fs.writeFileSync(document, bytes);
  assert.equal(
    RuntimeIncrementalState.seedEmitDir({
      ...seed,
      fromBundle: { file: document, annex: "record" },
    }),
    undefined,
  );
  assert.deepEqual(fs.readdirSync(target), []);

  const parked = path.join(root, "parked");
  fs.mkdirSync(parked);
  fs.writeFileSync(path.join(parked, info), "{}");
  const existing = path.join(target, info);
  fs.writeFileSync(existing, "original");
  const restore = () =>
    RuntimeIncrementalState.seedEmitDir({ ...seed, fromDirectory: parked });
  const result = restore();
  assert.equal(fs.readFileSync(existing, "utf8"), "original");
  assert.equal(result, undefined);
  fs.unlinkSync(existing);
  assert.deepEqual(restore()?.seededFiles, [info]);
  assert.equal(fs.readFileSync(existing, "utf8"), "{}");

  // A parked generation of another directory arrives whole, and its build info
  // names each source from the new one. A bare name would read as a library.
  const emit = path.join(root, "deep", "emit");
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
  assert.deepEqual(
    JSON.parse(fs.readFileSync(path.join(emit, info), "utf8")).fileNames,
    ["../../src/a.ts", "./own.ts"],
  );

  // Outputs without their build info prove nothing, wherever they come from.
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
