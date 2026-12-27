import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { captureLSPPluginSelectionInputs } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/captureLSPPluginSelectionInputs";
import { PluginBuildEnvironmentWitness } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildEnvironmentWitness";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the language server receives every required SDK digest (#3382).
 *
 * 1. Record a file and a listing whose native and UTF-16 orders differ.
 * 2. Mix those proofs with metadata in both orders and check the wire rows.
 * 3. Change just the file bytes and refuse the old digest.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the SDK observers and the session capture with real temporary paths and two overlapping witness maps.
 * @evidence contracts/testing.md#independent-expectations The expected SHA-256 inputs are authored file bytes and literal kind, name and NUL frames in UTF-8 byte order.
 * @evidence contracts/testing.md#distinguishing-cases Both orders retain one row per path. An ordinary path has no digest. The native unit checks polling after publication.
 * @evidence contracts/testing.md#execution-ownership This discovered TypeScript unit uses local files and no plugin process.
 */
export function test_ttscserver_selection_keeps_sdk_fallbacks(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("lsp-sdk-"));
  const file = path.join(root, "unit.go");
  const settled = path.join(root, "\ue000");
  fs.writeFileSync(file, "one");
  fs.writeFileSync(settled, "two");
  fs.mkdirSync(path.join(root, "\u{10000}"));
  const stats = new Map<string, string>();
  const proofs = new Map<string, string>();
  for (const location of [root, file, settled])
    PluginBuildEnvironmentWitness.add(stats, location);
  PluginBuildEnvironmentWitness.executableDigest(file, proofs);
  PluginBuildEnvironmentWitness.sdkEntries(root, proofs);
  const capture = (...inputs: Map<string, string>[]) =>
    captureLSPPluginSelectionInputs({
      deferredHostInputs: [],
      hostInputHashes: {},
      hostInputRealpaths: {},
      hostInputs: [],
      pluginSources: {},
      workspaceInputs: PluginBuildEnvironmentWitness.watchInputs(inputs, root),
    })?.workspaceFiles;
  const digest = (bytes: string) =>
    createHash("sha256").update(bytes).digest("hex");
  for (const rows of [capture(stats, proofs), capture(proofs, stats)]) {
    assert.equal(rows?.length, 3);
    const proof = (location: string) => {
      const encoded = Buffer.from(location).toString("base64");
      const row = rows?.find((entry) => entry.path === encoded);
      assert.ok(row?.mode);
      assert.equal(row.kind, "stat");
      return "digest" in row ? row.digest : undefined;
    };
    assert.equal(proof(file), digest("one"), "SDK file digest missing");
    assert.equal(proof(root), digest("funit.go\0f\ue000\0d\u{10000}\0"));
    assert.equal(proof(settled), undefined);
  }
  fs.writeFileSync(file, "two");
  assert.equal(capture(proofs), undefined);
}
