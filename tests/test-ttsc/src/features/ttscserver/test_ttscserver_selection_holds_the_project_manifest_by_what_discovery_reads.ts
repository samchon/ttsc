import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { captureLSPPluginSelectionInputs } from "../../../../../packages/ttsc/src/launcher/internal/ttscserver/captureLSPPluginSelectionInputs";
import { DiscoveryManifestProjection } from "../../../../../packages/ttsc/src/plugin/internal/load/DiscoveryManifestProjection";
import { hashHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/hashHostInputPaths";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a language-server session's plugin selection holds the project
 * manifest plugin discovery alone read by the members discovery reads, as a
 * plugin load holds it, and hands the native host that manifest with those
 * members.
 *
 * A plugin load keeps its answer across an edit of a manifest member discovery
 * never reads (`DiscoveryManifestProjection`). The session capture compared
 * the manifest's whole hash and sent only its whole digest, so editing
 * `scripts` refused the selection at startup and ended a running session.
 *
 * 1. Capture a load that recorded the manifest's discovery projection: the
 *    manifest is named with the discovery members beside its digest.
 * 2. Edit `scripts` after the load: the capture still holds.
 * 3. Edit `dependencies` after the load: the capture refuses the selection.
 * 4. Capture a load that recorded no projection, as one whose descriptor or
 *    configuration also read the manifest: a `scripts` edit refuses it, and no
 *    manifest is named.
 *
 * @evidence contracts/testing.md#behavioral-verification The real captureLSPPluginSelectionInputs runs over a real manifest with the load's own hash (hashHostInputPaths) and projection (DiscoveryManifestProjection.observe), and its returned wire value is inspected.
 * @evidence contracts/testing.md#independent-expectations Whether each edit touches a member discovery reads is written in the case; the wire's member list is compared with the projection's own member set, and the manifest path with the input the load reported.
 * @evidence contracts/testing.md#distinguishing-cases An unread-member edit holds only when the load recorded a projection; a read-member edit refuses with one; a load without one keeps the whole-hash rule and names nothing.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary project and runs no native host.
 */
export function test_ttscserver_selection_holds_the_project_manifest_by_what_discovery_reads(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttscserver-discovery-manifest-"),
  );
  const manifest = path.join(root, "package.json");
  const original = JSON.stringify(
    {
      name: "app",
      scripts: { build: "ttsc" },
      dependencies: { plugin: "1.0.0" },
    },
    null,
    2,
  );
  fs.writeFileSync(manifest, original);
  const hash = hashHostInputPaths([manifest])[manifest]!;
  assert.equal(typeof hash, "string", "the manifest is hashed");
  const projection = DiscoveryManifestProjection.observe(manifest, hash);
  assert.notEqual(projection, undefined, "the manifest is projected");
  const load = (projected: boolean) => ({
    deferredHostInputs: [],
    discoveryManifestProjections: projected
      ? { [manifest]: projection! }
      : {},
    hostInputHashes: { [manifest]: hash },
    hostInputRealpaths: {},
    hostInputs: [manifest],
    pluginSources: {},
  });

  // 1. The manifest is named with the discovery members.
  const captured = captureLSPPluginSelectionInputs(load(true));
  assert.notEqual(captured, undefined, "the unchanged load is captured");
  assert.deepEqual(captured!.discoveryManifests, [manifest]);
  assert.deepEqual(captured!.discoveryManifestMembers, [
    ...DiscoveryManifestProjection.MEMBERS,
  ]);
  assert.equal(
    typeof captured!.descriptorFiles[root]?.["package.json"],
    "string",
    "its digest still travels",
  );

  // 2. A member discovery never reads.
  fs.writeFileSync(manifest, original.replace('"ttsc"', '"ttsc --watch"'));
  assert.notEqual(
    captureLSPPluginSelectionInputs(load(true)),
    undefined,
    "a scripts edit keeps the selection",
  );

  // 3. A member discovery reads.
  fs.writeFileSync(manifest, original.replace('"1.0.0"', '"2.0.0"'));
  assert.equal(
    captureLSPPluginSelectionInputs(load(true)),
    undefined,
    "a dependency edit refuses the selection",
  );

  // 4. A load without a projection keeps the whole-hash rule.
  fs.writeFileSync(manifest, original);
  const whole = captureLSPPluginSelectionInputs(load(false));
  assert.notEqual(whole, undefined, "the unchanged load is captured");
  assert.equal(whole!.discoveryManifests, undefined, "nothing is named");
  assert.equal(whole!.discoveryManifestMembers, undefined, "no members");
  fs.writeFileSync(manifest, original.replace('"ttsc"', '"ttsc --watch"'));
  assert.equal(
    captureLSPPluginSelectionInputs(load(false)),
    undefined,
    "without a projection a scripts edit refuses the selection",
  );
}
