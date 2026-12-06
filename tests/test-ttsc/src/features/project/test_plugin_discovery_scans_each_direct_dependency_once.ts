import assert from "node:assert/strict";

import { PluginPackageResolution } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginPackageResolution";

/**
 * Verifies automatic plugin discovery scans the project's dependencies and dev
 * dependencies, each name once, and nothing else.
 *
 * A linter or transformer is usually a dev dependency: `@ttsc/lint` listed only
 * under `devDependencies` must still be discovered. Peer and optional entries
 * are not the project's own tools, and a package listed in both direct fields
 * must not contribute its plugin twice.
 *
 * 1. Read names from dependency-only, dev-dependency-only and overlapping
 *    manifests.
 * 2. Contrast peer and optional entries and dependency fields that are not
 *    objects.
 *
 * @evidence contracts/testing.md#behavioral-verification The resolver's own name extraction returns the scanned population for each authored manifest.
 * @evidence contracts/testing.md#independent-expectations The npm manifest fields define direct dependencies; the expected lists are written from the authored keys in manifest order.
 * @evidence contracts/testing.md#distinguishing-cases A dev-only tool, an overlap across both fields, ignored peer and optional fields, and string or null fields are separate rows.
 * @evidence contracts/testing.md#execution-ownership Unit test: the extraction runs in this process on literal manifests. Package lookup and plugin markers belong to the resolution units; `utility/lint-transport` discovers an installed `@ttsc/lint` through the launcher.
 */
export function test_plugin_discovery_scans_each_direct_dependency_once(): void {
  const names = PluginPackageResolution.directDependencyNames;
  assert.deepEqual(names({ devDependencies: { "@ttsc/lint": "*" } }), [
    "@ttsc/lint",
  ]);
  assert.deepEqual(names({ dependencies: { typia: "*" } }), ["typia"]);
  assert.deepEqual(
    names({
      dependencies: { typia: "*", shared: "*" },
      devDependencies: { shared: "*", "@ttsc/lint": "*" },
    }),
    ["typia", "shared", "@ttsc/lint"],
  );
  assert.deepEqual(
    names({
      peerDependencies: { peer: "*" },
      optionalDependencies: { optional: "*" },
    } as Parameters<typeof names>[0]),
    [],
  );
  assert.deepEqual(
    names({
      dependencies: "typia",
      devDependencies: null,
    } as unknown as Parameters<typeof names>[0]),
    [],
  );
}
