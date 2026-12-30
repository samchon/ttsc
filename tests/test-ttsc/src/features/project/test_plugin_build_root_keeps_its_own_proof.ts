import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CapabilityProject } from "../../internal/CapabilityProject";

/**
 * Verifies that a physical build root needs no duplicate host input (#3457).
 *
 * 1. Load the ordinary root and inspect both input populations.
 * 2. Keep the same bytes behind a new link. The cached selection is stale, and the
 *    next one holds.
 *
 * @evidence contracts/testing.md#behavioral-verification The loader returns both populations and the resolver rechecks its own persisted answer.
 * @evidence contracts/testing.md#independent-expectations The descriptor selects the single authored module and reads no file in its directory.
 * @evidence contracts/testing.md#distinguishing-cases The module bytes stay equal while its physical location changes.
 * @evidence contracts/testing.md#execution-ownership The private project supplies both commands in process and owns the link.
 */
export function test_plugin_build_root_keeps_its_own_proof(): void {
  const project = new CapabilityProject();
  const root = path.join(project.root, "plugin");
  const loaded = project.load(() => {});
  assert.deepEqual(Object.keys(loaded.pluginSources), [root]);
  assert.ok(!loaded.hostInputs.includes(root), "duplicated the build root");
  const first = project.resolve();
  assert.equal(first.current(), true);
  fs.renameSync(root, path.join(project.root, "moved"));
  project.link("moved", root);
  assert.equal(first.current(), false);
  assert.equal(project.resolve().current(), true);
  const next = project.load(() => {});
  assert.equal(next.hostInputRealpaths[root], path.join(project.root, "moved"));
}
