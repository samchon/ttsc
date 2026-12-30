import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { EmitOwnershipIndex } from "../../../../../packages/ttsc/src/compiler/internal/EmitOwnershipIndex";
import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";

/**
 * Verifies ordinary compiler output never adopts a neighboring file as runtime
 * bundle authority, including a user file with the private artifact's name.
 *
 * 1. Author normal JavaScript, its source and an unrelated malformed marker.
 * 2. Inventory and resolve actual source ownership through the ordinary API.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual inventory, provenance lookup and output reads keep serving normal JS beside unrelated reserved-name data.
 * @evidence contracts/testing.md#independent-expectations Authored JS and its native physical source/output paths determine results without decoding product metadata.
 * @evidence contracts/testing.md#distinguishing-cases Ordinary physical emit with malformed neighboring data contrasts explicitly bundled runtime generations.
 * @evidence contracts/testing.md#execution-ownership The named unit entry invokes maintained file/index owners over portable scratch, without compiler, installer or runtime host execution.
 */
export function test_runtimeemitbundle_preserves_unbundled_output_ownership(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-unbundled-owner-"));
  try {
    const source = path.join(root, "source.ts");
    const emitted = path.join(root, "main.js");
    fs.writeFileSync(source, "export const value = 7;");
    fs.writeFileSync(emitted, "exports.value = 7;");
    fs.writeFileSync(
      path.join(root, RuntimeEmitBundle.filename),
      "authored-neighbor",
    );
    const outputs = EmitOwnershipIndex.listOutputs(root);
    const index = new EmitOwnershipIndex({
      emitDir: root,
      rootDir: root,
      outputs,
      emittedSources: { [emitted]: [fs.realpathSync.native(source)] },
    });
    assert.equal(index.find(source), fs.realpathSync.native(emitted));
    assert.equal(index.readOutput(emitted), "exports.value = 7;");
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
