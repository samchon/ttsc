import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { readCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/readCapabilityResolution";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { writeCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/writeCapabilityResolution";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a recorded capability answer holds across an edit to a project
 * manifest member plugin discovery never reads, and is refused after an edit to
 * one it reads.
 *
 * Plugin discovery reads the project's `package.json` for its dependency maps
 * and for the members Node's resolution reads, and the answer was proven by the
 * manifest's whole text, so editing `description` or `scripts` walked discovery
 * again, and every adapter generation it fed compiled again.
 *
 * 1. Load the plugins of a project without any, with the actual loader, and record
 *    its answer with the actual capability cache writer.
 * 2. Edit `description`, then `scripts`, of the manifest: the actual reader still
 *    returns the answer, and a new load records the same discovery projection.
 * 3. Edit `devDependencies`, then `exports`: the reader refuses the answer, and a
 *    new load records another projection.
 * 4. Extend a config of a package, then the manifest itself: only the first
 *    keeps a projection (samchon/ttsc#2602).
 *
 * @evidence contracts/testing.md#behavioral-verification The actual loader, cache writer and cache reader judge real edits of a real manifest.
 * @evidence contracts/testing.md#independent-expectations Which members discovery reads is written literally from the discovery code: dependency maps and the members Node's package resolution reads; every expectation is a literal hit, miss or equality.
 * @evidence contracts/testing.md#distinguishing-cases Two unread members hold and two read members, one dependency map and one resolution member, refuse; the loader's projection is compared across the same edits.
 * @evidence contracts/testing.md#execution-ownership Unit test over a temporary project without plugins: no descriptor is evaluated, nothing is built and no host runs.
 */
export function test_capabilityresolutioncache_holds_across_manifest_members_discovery_never_reads(): void {
  const cwd = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-capability-manifest-"),
  );
  const tsconfig = path.join(cwd, "tsconfig.json");
  const manifestFile = path.join(cwd, "package.json");
  const manifest = {
    name: "app",
    version: "1.0.0",
    description: "an application",
    scripts: { build: "ttsc" },
  };
  fs.writeFileSync(tsconfig, JSON.stringify({ compilerOptions: {} }));
  const write = (change: Record<string, unknown> = {}) =>
    fs.writeFileSync(
      manifestFile,
      JSON.stringify({ ...manifest, ...change }, null, 2),
    );
  write();
  const key = {
    cwd,
    env: { TTSC_CACHE_DIR: path.join(cwd, "cache") },
    // Without a store every lookup streams the whole Node runtime (#1725).
    identities: PluginContentIdentities.open({
      projectRoot: cwd,
      cacheDir: TestProject.sharedPluginCache(),
      env: process.env,
    }),
    tsconfig: "tsconfig.json",
    version: "1.2.3",
  };
  const load = () => loadProjectPlugins({ binary: "", tsconfig });
  const loaded = load();
  assert.deepEqual(loaded.nativePlugins, []);
  assert.ok(loaded.hostInputs.includes(manifestFile));
  writeCapabilityResolution(key, {
    discoveryManifestProjections: loaded.discoveryManifestProjections,
    hostInputHashes: loaded.hostInputHashes,
    hostInputRealpaths: loaded.hostInputRealpaths,
    hostInputs: loaded.hostInputs,
    manifest: "[]",
    pluginSources: {},
    plugins: [],
    projectContext: '{"physicalProjectRoot":"/fixture"}',
  });
  assert.notEqual(readCapabilityResolution(key), null, "unchanged");
  const projection = (value: ReturnType<typeof load>) =>
    value.discoveryManifestProjections?.[manifestFile];

  const ledger = new TestFailureLedger();
  for (const change of [
    { description: "edited" },
    { scripts: { build: "ttsc --watch" } },
  ])
    ledger.row(`discovery never reads ${Object.keys(change)[0]}`, () => {
      write(change);
      assert.notEqual(readCapabilityResolution(key), null);
      assert.equal(projection(load()), projection(loaded));
    });
  for (const change of [
    { devDependencies: { "@ttsc/lint": "1.0.0" } },
    { exports: "./lib/index.js" },
  ])
    ledger.row(`discovery reads ${Object.keys(change)[0]}`, () => {
      write(change);
      assert.equal(readCapabilityResolution(key), null);
      const moved = projection(load());
      assert.ok(moved !== undefined && moved !== projection(loaded));
    });

  // A package lookup passes through the manifest around the config and reads
  // only members of discovery's set; a chain that extends the manifest itself
  // reads all of it.
  const preset = path.join(cwd, "node_modules", "preset", "tsconfig.json");
  fs.mkdirSync(path.dirname(preset), { recursive: true });
  fs.writeFileSync(preset, "{}");
  for (const [base, held] of [
    ["preset/tsconfig.json", true],
    ["./package.json", false],
  ] as const)
    ledger.row(`extends ${base}`, () => {
      fs.writeFileSync(tsconfig, JSON.stringify({ extends: base }));
      write();
      const before = projection(load());
      assert.equal(before !== undefined, held);
      write({ scripts: { build: "ttsc --watch" } });
      assert.equal(projection(load()), before);
    });
  ledger.throwIfFailed("a manifest edit was judged wrong");
}
