import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { SourcePluginAdmission } from "../../../../../packages/ttsc/src/plugin/internal/source/SourcePluginAdmission";
import { pluginSourceDigest } from "../../../../../packages/ttsc/src/plugin/internal/source/pluginSourceDigest";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies cache exclusion after resolving plugin and cache aliases (#3195).
 *
 * 1. Point a cache parent at a plugin with a missing cache suffix.
 * 2. Reverse the alias and check an existing destination.
 * 3. Retarget the same link into a pruned subtree and then back.
 *
 * @evidence contracts/testing.md#behavioral-verification The build guard, store opener, late admission and direct source proof see actual links or junctions.
 * @evidence contracts/testing.md#independent-expectations A cache under the plugin would add selected files. A cache under its node_modules is excluded.
 * @evidence contracts/testing.md#distinguishing-cases Lexical containment, resolving only existing leaves and keeping the first target across calls miss different transitions.
 * @evidence contracts/testing.md#execution-ownership A test-owned directory holds the source, aliases and candidate caches. No plugin or compiler runs.
 */
export function test_plugin_cache_admission_checks_physical_source_coverage(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-cache-path-"));
  const source = path.join(root, "source");
  const alias = path.join(root, "alias");
  const excluded = path.join(source, "node_modules");
  const kind = process.platform === "win32" ? "junction" : "dir";
  fs.mkdirSync(excluded, { recursive: true });
  fs.writeFileSync(path.join(source, "main.go"), "package main\n");
  fs.symlinkSync(source, alias, kind);
  const cache = path.join(alias, "cache", "nested");
  const reject = (directory: string, target: string) =>
    assert.throws(
      () =>
        SourcePluginAdmission.requireCachesOutsideSources(
          [target],
          [directory],
        ),
      /lies inside the plugin source/,
      "a cache alias entered a keyed source tree",
    );
  reject(source, cache);
  reject(alias, source);
  const store: PluginContentIdentities.Store = {
    root: cache,
    references: new Map(),
    listings: new Set(),
    version: "test",
  };
  const open = () =>
    PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: cache,
      env: {},
      sources: [source],
    });
  assert.equal(open(), undefined);
  assert.equal(PluginContentIdentities.outside(store, [source]), undefined);
  assert.equal(
    PluginContentIdentities.sourceDirectory(store, source, () => {
      assert.fail("a source proof consulted its own cache");
    }),
    pluginSourceDigest(source),
  );
  assert.equal(fs.existsSync(path.join(source, "cache")), false);

  fs.unlinkSync(alias);
  fs.symlinkSync(excluded, alias, kind);
  SourcePluginAdmission.requireCachesOutsideSources([cache], [source]);
  assert.equal(PluginContentIdentities.outside(store, [source]), store);
  fs.unlinkSync(alias);
  fs.symlinkSync(source, alias, kind);
  fs.mkdirSync(cache, { recursive: true });
  reject(source, cache);
  assert.equal(PluginContentIdentities.outside(store, [source]), undefined);
  assert.deepEqual(fs.readdirSync(cache), []);
}
