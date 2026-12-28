import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { CapabilityResolutionFormat } from "../../../../../packages/ttsc/src/plugin/internal/CapabilityResolutionFormat";
import { readCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/readCapabilityResolution";
import { PluginBinaryUse } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBinaryUse";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { writeCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/writeCapabilityResolution";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a capability answer cannot reserve another request's binary when the
 * same project files support both answers.
 *
 * 1. Publish two environment selections and check each without reserving.
 * 2. Exchange the complete records and request reservations for both.
 * 3. Repair one selection and check only its binary is reserved.
 * 4. Change one capability flag without changing the request.
 * 5. Reserve a binary whose key is locked, one outside every key, and one below a
 *    linked cache.
 *
 * @evidence contracts/testing.md#behavioral-verification The production writer and reader use real cache keys and binaries. The reservation owner reports which binaries are held.
 * @evidence contracts/testing.md#independent-expectations Each environment selects its own authored binary and the input digest comes from the literal config.
 * @evidence contracts/testing.md#distinguishing-cases Intact but displaced records, a repaired request, and same-key damage have different expected hits. A held lock, a foreign name and a linked cache refuse a reservation, while the same record answers a reader that reserves nothing.
 * @evidence contracts/testing.md#execution-ownership One private project supplies both binaries and a runtime file. Nothing is launched.
 */
export function test_capabilityresolutioncache_refuses_displaced_binaries(): void {
  const cwd = TestProject.physicalPath(
    TestProject.createProject({ "tsconfig.json": "{}", runtime: "node" }),
  );
  const cache = path.join(cwd, "cache");
  const input = path.join(cwd, "tsconfig.json");
  const hash = crypto.createHash("sha256").update("{}").digest("hex");
  const request = (selection: string) => {
    const options = {
      cwd,
      tsconfig: "tsconfig.json",
      version: "1.0.0",
      env: {
        SELECTION: selection,
        TTSC_CACHE_DIR: cache,
        TTSC_NODE_BINARY: path.join(cwd, "runtime"),
      },
    };
    const file = CapabilityResolutionFormat.resolutionFile(options);
    assert.ok(file);
    const directory = path.join(cache, "plugins", selection.repeat(32));
    const binary = path.join(
      directory,
      process.platform === "win32" ? "plugin.exe" : "plugin",
    );
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(binary, selection);
    const write = () =>
      writeCapabilityResolution(options, {
        hostInputs: [input],
        hostInputHashes: { [input]: hash },
        hostInputRealpaths: { [input]: fs.realpathSync.native(input) },
        manifest: "[]",
        pluginSources: {},
        plugins: [{ binary, capabilities: { graphNodes: true } }],
        projectContext: null,
      });
    const read = (reserveBinaries: boolean) =>
      readCapabilityResolution({ ...options, reserveBinaries });
    assert.ok(write());
    assert.equal(read(false)?.plugins[0]?.binary, binary);
    return { binary, directory, file, read, write };
  };
  const a = request("a");
  const b = request("b");
  assert.notEqual(a.file, b.file);
  const original = fs.readFileSync(a.file);
  fs.copyFileSync(b.file, a.file);
  fs.writeFileSync(b.file, original);
  assert.deepEqual(
    [a.read(true), b.read(true)],
    [null, null],
    "displaced capability records must not reserve binaries",
  );
  assert.equal(PluginBinaryUse.holds(a.directory), false);
  assert.equal(PluginBinaryUse.holds(b.directory), false);
  assert.ok(a.write());
  assert.equal(a.read(true)?.plugins[0]?.binary, a.binary);
  assert.equal(b.read(true), null);
  assert.equal(PluginBinaryUse.holds(a.directory), true);
  assert.equal(PluginBinaryUse.holds(b.directory), false);

  const damaged = JSON.parse(fs.readFileSync(a.file, "utf8"));
  damaged.plugins[0].capabilities.graphNodes = false;
  fs.writeFileSync(a.file, JSON.stringify(damaged));
  assert.equal(a.read(true), null, "changed capability flag");

  assert.ok(b.write());
  const lock = `${b.directory}.lock`;
  const lease = acquirePluginBuildLock(lock);
  assert.ok(lease, "nobody holds the lock of the key");
  assert.equal(b.read(true), null, "a locked key");
  assert.equal(releasePluginBuildLock(lock, lease), true);
  const unkeyed = request("z");
  assert.equal(unkeyed.read(true), null, "a name that is no key");
  const plugins = path.join(cache, "plugins");
  const moved = path.join(cache, "moved");
  fs.renameSync(plugins, moved);
  fs.symlinkSync(
    moved,
    plugins,
    process.platform === "win32" ? "junction" : "dir",
  );
  assert.equal(b.read(true), null, "a linked cache");
  assert.equal(b.read(false)?.plugins[0]?.binary, b.binary);
  assert.deepEqual(
    [b, unkeyed].map(({ directory }) => PluginBinaryUse.holds(directory)),
    [false, false],
  );
}
