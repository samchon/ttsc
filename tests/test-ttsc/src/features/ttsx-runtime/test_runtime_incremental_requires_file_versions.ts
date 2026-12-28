import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a carried output needs its own current build info entry.
 *
 * 1. Seed a real output and associate it with its listed source.
 * 2. Admit both upstream file version forms and reject missing versions.
 * 3. Deny pending owners, malformed lists and aliases still awaiting emit. Refuse
 *    an output with two owners, a moved or unreadable owner, another hard
 *    link's version, no ordinary file of its own, or a stale name of the file
 *    that stays.
 * 4. Drop the outputs of a removed source, and every output of a failed check.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production carry verifier over private source, output and build info files.
 * @evidence contracts/testing.md#independent-expectations The fixture fixes the owner and the one-based upstream file IDs.
 * @evidence contracts/testing.md#distinguishing-cases Valid versions, missing entries, pending tuples, changes, duplicate paths, moving directory links and native aliases separate proof from presence. A removed source, a failed check and an emit-only failure separate what stays.
 * @evidence contracts/testing.md#execution-ownership The unit owns all files through TestProject and invokes no compiler.
 */
export function test_runtime_incremental_requires_file_versions(): void {
  const dir = fs.realpathSync.native(TestProject.tmpdir("ttsc-carry-"));
  const source = path.join(dir, "a.ts");
  const output = path.join(dir, "a.js");
  const buildInfoFile = path.join(dir, ".ttsc.tsbuildinfo");
  fs.writeFileSync(source, "export const a = 1;");
  fs.writeFileSync(output, "exports.a = 1;");
  type Carry = Parameters<
    typeof RuntimeIncrementalState.verifyCarriedOutputs
  >[0];
  const accepts = (
    fields: Record<string, unknown>,
    change: Partial<Carry> = {},
    owners: string[] = [source],
  ) => {
    fs.writeFileSync(
      buildInfoFile,
      JSON.stringify({
        version: "7.1.2",
        fileNames: ["./a.ts"],
        fileInfos: ["v1"],
        ...fields,
      }),
    );
    return RuntimeIncrementalState.verifyCarriedOutputs({
      emitDir: dir,
      seed: {
        previousEmitDir: dir,
        emittedSources: { [output]: owners },
        seededFiles: ["a.js"],
        buildInfoFile,
      },
      listed: [source],
      written: new Set(),
      predictOutputs: () => [output],
      status: 0,
      skipDiagnosticsCheck: false,
      ...change,
    }).ok;
  };
  assert.equal(accepts({}), true);
  assert.equal(accepts({ fileInfos: [{ version: "v1" }] }), true);
  const linked = path.join(dir, "linked");
  const throughLink = {
    fileNames: ["./linked/a.ts", "./linked/./a.ts"],
    fileInfos: ["v1", "v1"],
  };
  assert.equal(accepts(throughLink), false);
  fs.symlinkSync(dir, linked, "junction");
  try {
    assert.equal(accepts(throughLink), true);
  } finally {
    fs.unlinkSync(linked);
  }
  assert.equal(accepts(throughLink), false);
  const alias = path.join(dir, "A.TS");
  const pendingAlias = {
    fileNames: ["./a.ts", "./A.TS"],
    fileInfos: ["v1", "v2"],
    changeFileSet: [2],
  };
  // The sibling may already refer to a.ts on this volume.
  if (fs.existsSync(alias)) {
    assert.equal(accepts({ fileNames: ["./A.TS"] }), true);
  } else {
    fs.writeFileSync(alias, "export const a = 2;");
    assert.equal(accepts(pendingAlias), true);
    fs.unlinkSync(alias);
    fs.linkSync(source, alias);
  }
  assert.equal(accepts(pendingAlias), false);
  assert.equal(
    accepts({ ...pendingAlias, changeFileSet: [], fileInfos: ["v1"] }),
    false,
  );
  for (const fields of [
    { fileInfos: [] },
    { fileInfos: [null] },
    { fileInfos: [""] },
    { fileInfos: [{}] },
    { changeFileSet: [1] },
    { changeFileSet: "1" },
    { changeFileSet: [0] },
    { affectedFilesPendingEmit: [1] },
    { affectedFilesPendingEmit: [[1]] },
    { affectedFilesPendingEmit: [[1, 2]] },
    { affectedFilesPendingEmit: [[]] },
    {
      fileNames: ["./a.ts", "./a.ts"],
      fileInfos: ["v1", "v2"],
      changeFileSet: [2],
    },
    {
      fileNames: ["./a.ts", "./a.ts"],
      fileInfos: ["v1", "v2"],
      changeFileSet: [1],
    },
  ])
    assert.equal(accepts(fields), false, JSON.stringify(fields));

  // A second source of the program: its state leaves the first one's alone,
  // but a list that names no such file says nothing about either.
  const other = path.join(dir, "b.ts");
  fs.writeFileSync(other, "export const b = 1;");
  const both = { fileNames: ["./a.ts", "./b.ts"], fileInfos: ["v1", "v2"] };
  for (const [fields, expected] of [
    [{ changeFileSet: [2] }, true],
    [{ affectedFilesPendingEmit: [2, [2], [2, 1]] }, true],
    [{ changeFileSet: [3] }, false],
    [{ changeFileSet: [1.5] }, false],
    [{ affectedFilesPendingEmit: [3] }, false],
    [{ affectedFilesPendingEmit: 2 }, false],
    [{ affectedFilesPendingEmit: [[2, 1, 1]] }, false],
    [{ affectedFilesPendingEmit: [[2, "1"]] }, false],
    [{ version: "" }, false],
    [{ version: 7 }, false],
    [{ fileNames: "./a.ts" }, false],
    [{ fileInfos: { 0: "v1" } }, false],
  ] as const)
    assert.equal(
      accepts({ ...both, ...fields }),
      expected,
      JSON.stringify(fields),
    );

  // A version proves the name it was read under, not another hard link.
  fs.linkSync(source, path.join(dir, "copy.ts"));
  assert.equal(accepts({ fileNames: ["./copy.ts"] }), false);
  assert.equal(
    accepts({ fileNames: ["./copy.ts", "./a.ts"], fileInfos: ["v1", "v1"] }),
    true,
  );

  // One output has one owner, before and now.
  assert.equal(accepts(both, { listed: [source, source] }), true);
  assert.equal(accepts(both, { listed: [source, other] }), false);
  assert.equal(accepts(both, {}, [source, other]), false);
  assert.equal(accepts(both, {}, [other]), false, "the owner moved");
  assert.equal(
    accepts(both, { listed: [source, path.join(dir, "absent.ts")] }),
    false,
    "a listed source that cannot be read may own the output",
  );
  assert.equal(
    accepts({ changeFileSet: [1] }, { written: new Set([output]) }),
    true,
    "a file this build wrote needs no proof",
  );
  // Removing a stale name of a kept file could remove the file itself where
  // names differ in case alone.
  const stale = path.join(dir, "stale.js");
  for (const linked of [false, true]) {
    if (linked) fs.linkSync(output, stale);
    else fs.writeFileSync(stale, "stale");
    assert.equal(
      accepts(both, {
        seed: {
          previousEmitDir: dir,
          emittedSources: { [output]: [source] },
          seededFiles: ["a.js", "stale.js"],
          buildInfoFile,
        },
      }),
      !linked,
    );
    assert.equal(fs.existsSync(stale), linked);
  }
  fs.unlinkSync(stale);
  fs.unlinkSync(output);
  assert.equal(accepts({}), false, "a missing output");
  fs.mkdirSync(output);
  assert.equal(accepts({}), false, "a folder in place of an output");
  fs.rmdirSync(output);

  // The next build carries only what the current Program still emits.
  const file = (name: string): string => path.join(dir, name);
  const carry = (status: number, skipDiagnosticsCheck: boolean) => {
    for (const name of ["a.js", "a.js.map", "a.d.ts", "gone.js", "gone.js.map"])
      fs.writeFileSync(file(name), name);
    fs.writeFileSync(
      buildInfoFile,
      JSON.stringify({
        version: "7.1.2",
        fileNames: ["./a.ts"],
        fileInfos: ["v1"],
      }),
    );
    const verdict = RuntimeIncrementalState.verifyCarriedOutputs({
      emitDir: dir,
      seed: {
        previousEmitDir: dir,
        emittedSources: {
          [output]: [source],
          [file("gone.js")]: [file("gone.ts")],
        },
        seededFiles: ["a.js", "a.js.map", "a.d.ts", "gone.js", "gone.js.map"],
        buildInfoFile,
      },
      listed: [source],
      written: new Set(),
      predictOutputs: () => [output],
      status,
      skipDiagnosticsCheck,
    });
    assert.ok(verdict.ok);
    return [
      Object.keys(verdict.carriedSources),
      ["a.js", "a.js.map", "a.d.ts", "gone.js", "gone.js.map"].filter((name) =>
        fs.existsSync(file(name)),
      ),
      fs.existsSync(buildInfoFile),
    ];
  };
  const kept = [[output], ["a.js", "a.js.map"], true];
  assert.deepEqual(carry(0, false), kept);
  assert.deepEqual(carry(2, true), kept, "an emit-only build keeps outputs");
  assert.deepEqual(
    carry(2, false),
    [[], [], true],
    "a failed check keeps none",
  );
}
