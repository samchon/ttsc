import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { PluginLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginLoadAnswers";
import { SourceBuildCachePreparation } from "../../../../../packages/ttsc/src/plugin/internal/source/SourceBuildCachePreparation";
import { acquirePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/acquirePluginBuildLock";
import { releasePluginBuildLock } from "../../../../../packages/ttsc/src/plugin/internal/source/releasePluginBuildLock";
import { writeCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/writeCapabilityResolution";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies a safe cache root cannot redirect writes into a source (#3195).
 *
 * 1. Redirect answer writes and usage refreshes into a module.
 * 2. Redirect the binary folder first into the module, then into node_modules.
 * 3. Put a source at a record directory and redirect the capability store.
 * 4. Replace a key during a wait or build, then redirect Go's object cache while
 *    selecting packages. Restore the cache and retry.
 *
 * @evidence contracts/testing.md#behavioral-verification The record writer, usage refresh and actual build admission see linked children of a real cache.
 * @evidence contracts/testing.md#independent-expectations The selected module keeps its entries and timestamps. Its excluded installation directory can hold an explicit binary cache. A compiler with an unsafe object cache must never start.
 * @evidence contracts/testing.md#distinguishing-cases Ordinary cache parents hide child links from a root-only admission. The excluded destination permits an alias. Counting builds distinguishes a late publication refusal from safe admission.
 * @evidence contracts/testing.md#execution-ownership The unit owns every file and uses directory links or junctions. Go replies are supplied in process.
 */
export function test_plugin_cache_rejects_redirected_payloads(): void {
  const fixture = new SourceBuildFixture();
  const { cacheDir, root, source } = fixture;
  const store = PluginContentIdentities.open({
    projectRoot: root,
    cacheDir,
    env: {},
    sources: [source],
  });
  assert.ok(store);
  const answers = path.join(cacheDir, "answers");
  const kind = process.platform === "win32" ? "junction" : "dir";
  const before = fs.readdirSync(source);
  fs.symlinkSync(source, answers, kind);
  PluginLoadAnswers.write(store, "unit", "key", "answer");
  assert.deepEqual(
    fs.readdirSync(source),
    before,
    "published through an answers alias",
  );
  fs.unlinkSync(answers);
  PluginLoadAnswers.write(store, "unit", "key", "answer");
  const name = fs.readdirSync(answers)[0]!;
  const moved = path.join(source, name);
  fs.renameSync(path.join(answers, name), moved);
  fs.rmdirSync(answers);
  fs.symlinkSync(source, answers, kind);
  fs.utimesSync(moved, 1, 1);
  const stamp = fs.statSync(moved).mtimeMs;
  PluginLoadAnswers.read(store, "unit", "key");
  assert.equal(fs.statSync(moved).mtimeMs, stamp);
  fs.unlinkSync(answers);
  fs.unlinkSync(moved);

  const plugins = path.join(cacheDir, "plugins");
  fs.symlinkSync(source, plugins, kind);
  assert.throws(() => fixture.build(), /lies inside the plugin source/);
  assert.deepEqual(fs.readdirSync(source), before);
  assert.equal(fixture.builds, 0);
  fs.unlinkSync(plugins);
  const excluded = path.join(source, "node_modules");
  fs.mkdirSync(excluded);
  fs.symlinkSync(excluded, plugins, kind);
  assert.equal(fs.readFileSync(fixture.build(), "utf8"), "built");
  assert.equal(fixture.builds, 1);
  fs.unlinkSync(plugins);

  for (const name of ["answers", "identities"]) {
    const parent = path.join(root, `parent-of-${name}`);
    const directory = path.join(parent, name);
    fs.mkdirSync(directory, { recursive: true });
    assert.equal(
      PluginContentIdentities.open({
        projectRoot: root,
        cacheDir: parent,
        env: {},
        sources: [directory],
      }),
      undefined,
      "opened metadata inside a source",
    );
    assert.deepEqual(fs.readdirSync(parent), [name]);
    assert.deepEqual(fs.readdirSync(directory), []);
  }

  const capabilities = path.join(cacheDir, "capabilities");
  const input = path.join(source, "main.go");
  const options = {
    cwd: root,
    env: {
      TTSC_CACHE_DIR: cacheDir,
      TTSC_NODE_BINARY: fixture.go.authorNode(),
    },
    tsconfig: "tsconfig.json",
    version: "unit",
  };
  const write = (pluginSources: Record<string, string>) =>
    writeCapabilityResolution(options, {
      hostInputHashes: { [input]: "proof" },
      hostInputRealpaths: { [input]: input },
      hostInputs: [input],
      manifest: "[]",
      plugins: [],
      pluginSources,
      projectContext: null,
    });
  fs.symlinkSync(source, capabilities, kind);
  const unchanged = fs.readdirSync(source);
  assert.equal(write({}), null);
  assert.deepEqual(fs.readdirSync(source), unchanged);
  fs.unlinkSync(capabilities);
  fs.mkdirSync(capabilities);
  assert.equal(write({ [capabilities]: "source" }), null);
  assert.deepEqual(fs.readdirSync(capabilities), []);
  assert.ok(write({}));

  const sibling = path.join(root, "external-replacement");
  fs.mkdirSync(sibling);
  fs.symlinkSync(sibling, plugins, kind);
  const cache = new SourceBuildCachePreparation({
    cacheDir,
    env: fixture.env,
    projectRoot: root,
  });
  Object.assign(cache, { buildDirectories: [source, sibling] });
  assert.throws(
    () => fixture.build({ cache, sourceDigests: cache.sourceDigests }),
    /lies inside the plugin source/,
  );
  assert.deepEqual(fs.readdirSync(sibling), []);
  fs.unlinkSync(plugins);

  // The key's parent stays put. A holder can publish a binary through the
  // replaced path, but no reader record or timestamp may follow it.
  const binary = fixture.build();
  const entry = path.dirname(binary);
  const lock = `${entry}.lock`;
  const lease = acquirePluginBuildLock(lock);
  assert.ok(lease);
  fs.rmSync(binary);
  const target = path.join(root, "foreign");
  fs.mkdirSync(target);
  const published = path.basename(binary);
  fs.writeFileSync(path.join(target, published), "other");
  assert.throws(
    () =>
      fixture.build({
        wait: () => {
          assert.equal(releasePluginBuildLock(lock, lease), true);
          fs.renameSync(entry, path.join(root, "retired"));
          fs.symlinkSync(target, entry, kind);
          return { outcome: "released" };
        },
      }),
    /unsafe plugin cache entry/,
  );
  assert.deepEqual(fs.readdirSync(target), [published]);
  fs.unlinkSync(entry);

  const reply = fixture.go.reply;
  fixture.go.reply = (query) => {
    const result = reply(query);
    if (query.args[0] === "build") {
      fs.renameSync(entry, path.join(root, "building"));
      fs.symlinkSync(source, entry, kind);
    }
    return result;
  };
  assert.throws(() => fixture.build(), /unsafe plugin cache entry/);
  assert.deepEqual(fs.readdirSync(source), unchanged);
  fs.unlinkSync(entry);

  // A late refusal to publish cannot undo Go's object writes (#3335).
  const cold = new SourceBuildFixture();
  const objects = path.join(cold.root, "objects");
  const build = () =>
    cold.build({
      env: { ...cold.env, TTSC_GO_CACHE_DIR: objects },
      packageOwnership: [{ entry: ".", kind: "executable" }],
    });
  const answer = cold.go.reply;
  cold.go.reply = (query) => {
    if (query.args.includes("-find")) {
      assert.equal(query.env.GOCACHE, objects);
      fs.symlinkSync(cold.source, objects, kind);
    }
    return answer(query);
  };
  assert.throws(build, /lies inside the plugin source/);
  assert.equal(
    cold.builds,
    0,
    "go build started after the object cache moved into a source",
  );
  fs.unlinkSync(objects);
  cold.go.reply = answer;
  assert.equal(fs.readFileSync(build(), "utf8"), "built");
  assert.equal(cold.builds, 1);
}
