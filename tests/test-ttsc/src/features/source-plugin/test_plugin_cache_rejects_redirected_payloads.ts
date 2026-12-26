import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { PluginLoadAnswers } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginLoadAnswers";
import { SourceBuildFixture } from "../../internal/SourceBuildFixture";

/**
 * Verifies a safe cache root cannot redirect writes into a source (#3195).
 *
 * 1. Point the answer folder at a module and attempt publication.
 * 2. Move a valid answer into the module and check its old timestamp survives.
 * 3. Redirect the binary folder first into the module, then into node_modules.
 *
 * @evidence contracts/testing.md#behavioral-verification The record writer, usage refresh and actual build admission see linked children of a real cache.
 * @evidence contracts/testing.md#independent-expectations The selected module keeps its entries and timestamps. Its excluded installation directory can hold an explicit binary cache.
 * @evidence contracts/testing.md#distinguishing-cases Ordinary cache parents hide both links from a root-only admission. The excluded destination distinguishes targeted checks from refusing every alias.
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
}
