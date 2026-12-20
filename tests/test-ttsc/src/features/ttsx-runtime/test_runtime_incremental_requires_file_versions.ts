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
 * 3. Deny pending owners, malformed lists and aliases still awaiting emit.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production carry verifier over private source, output and build info files.
 * @evidence contracts/testing.md#independent-expectations The fixture fixes the owner and the one-based upstream file IDs.
 * @evidence contracts/testing.md#distinguishing-cases Valid versions, missing entries, pending tuples, changes, duplicate paths, moving directory links and native aliases separate proof from presence.
 * @evidence contracts/testing.md#execution-ownership The unit owns all files through TestProject and invokes no compiler.
 */
export function test_runtime_incremental_requires_file_versions(): void {
  const dir = fs.realpathSync.native(TestProject.tmpdir("ttsc-carry-"));
  const source = path.join(dir, "a.ts");
  const output = path.join(dir, "a.js");
  const buildInfoFile = path.join(dir, ".ttsc.tsbuildinfo");
  fs.writeFileSync(source, "export const a = 1;");
  fs.writeFileSync(output, "exports.a = 1;");
  const accepts = (fields: Record<string, unknown>) => {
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
        emittedSources: { [output]: [source] },
        seededFiles: ["a.js"],
        buildInfoFile,
      },
      listed: [source],
      written: new Set(),
      predictOutputs: () => [output],
      status: 0,
      skipDiagnosticsCheck: false,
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
  ])
    assert.equal(accepts(fields), false, JSON.stringify(fields));
}
