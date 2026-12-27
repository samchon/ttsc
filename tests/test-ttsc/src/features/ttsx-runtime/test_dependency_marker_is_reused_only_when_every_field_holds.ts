import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { DependencyBuildAdmission } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildAdmission";
import { readDependencyCache } from "../../../../../packages/ttsc/src/launcher/internal/runtime/readDependencyCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a dependency marker is reused only when it fully describes the one
 * generation it names.
 *
 * Another process wrote the marker, perhaps an older ttsx. A field it lacks
 * cannot be guessed: without its module options a CommonJS emit loads as an ES
 * module, and without its owners a file of the same name is served for another
 * source. A generation name becomes a folder name, so it must not lead out.
 *
 * 1. Read a complete marker, then the same marker with each field absent,
 *    malformed or of another type.
 * 2. Read text that is no marker, and a marker that is missing.
 * 3. Select another generation with and without a matching inventory (#3496).
 * 4. Verify a waiter misses the mixed record and a builder repairs it once.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader runs over written markers and generation folders; its hit with every returned field, or its miss, is the observed result.
 * @evidence contracts/testing.md#independent-expectations The case supplies the actual files and writer paths. Each invalid marker changes one fact. The builder publishes the complete marker and a second call must reuse it.
 * @evidence contracts/testing.md#distinguishing-cases Two generations eventually have a script of the same name. Only one matches the recorded writer. An alias of the right one is valid. The repair and the next hit count builds.
 * @evidence contracts/testing.md#execution-ownership The case writes every file in its own temporary folder and calls the reader directly. No compiler or process runs.
 */
export function test_dependency_marker_is_reused_only_when_every_field_holds(): void {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsx-dependency-marker-"),
  );
  const cache = path.join(root, "entry");
  const file = path.join(root, "entry.json");
  const folder = (generation: string): string =>
    path.join(cache, `gen-${generation}`);
  const write = (location: string): void => {
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.writeFileSync(location, "exports.value = 1;\n");
  };
  const published = "a".repeat(32);
  const waiting = "b".repeat(32);
  const typed = "c".repeat(32);
  const output = path.join(folder(published), "lib", "index.js");
  const source = path.join(root, "src", "index.ts");
  write(output);
  write(path.join(folder(waiting), "index.mjs"));
  write(path.join(folder(typed), "index.d.ts"));
  fs.mkdirSync(path.join(folder(typed), "folder.js"));

  const complete = {
    generation: published,
    moduleOptions: { module: "commonjs" },
    emittedSources: { [output]: [source] },
    emittedSourceProofFailures: { [output]: "why" },
    outputs: ["lib/index.js"],
    rootDir: root,
  };
  const read = (marker: unknown) => {
    fs.writeFileSync(
      file,
      typeof marker === "string" ? marker : JSON.stringify(marker),
    );
    return readDependencyCache(cache, file);
  };
  const hit = {
    emitDir: folder(published),
    outputs: complete.outputs,
    emittedSources: complete.emittedSources,
    emittedProjectMarkers: undefined,
    emittedSourceProofFailures: complete.emittedSourceProofFailures,
    moduleOptions: complete.moduleOptions,
    rootDir: root,
  };

  // 1. The complete marker, and each field broken alone.
  assert.deepEqual(read(complete), hit);
  assert.deepEqual(read({ ...complete, moduleOptions: {} }), {
    ...hit,
    moduleOptions: {},
  });
  for (const change of [
    { generation: undefined },
    { generation: 1 },
    { generation: published.slice(1) },
    { generation: published.toUpperCase() },
    { generation: `${published}/../gen-${published}` },
    { rootDir: undefined },
    { rootDir: 1 },
    { moduleOptions: undefined },
    { moduleOptions: null },
    { moduleOptions: [] },
    { moduleOptions: "commonjs" },
    { moduleOptions: { module: 1 } },
    { outputs: undefined },
    { outputs: "lib/index.js" },
    { outputs: ["lib/index.js", 1] },
    { emittedSources: undefined },
    { emittedSources: null },
    { emittedSources: [] },
    { emittedSources: { "lib/index.js": [source] } },
    { emittedSources: { [output]: source } },
    { emittedSources: { [output]: ["src/index.ts"] } },
    { emittedSources: { [output]: [1] } },
    { bundledOutputs: false },
    { bundledOutputs: true },
  ])
    assert.equal(
      read({ ...complete, ...change }),
      null,
      JSON.stringify(change) + Object.keys(change).join(),
    );

  // 2. No marker at all.
  for (const text of ["", "{", "null", "[]", "1"])
    assert.equal(read(text), null, text);
  fs.rmSync(file);
  assert.equal(readDependencyCache(cache, file), null);

  // 3. Only the named generation is served, and only with JavaScript in it.
  const mixed = { ...complete, generation: waiting };
  assert.equal(read(mixed), null, "marker mixed output generations");
  const next = path.join(folder(waiting), "index.mjs");
  assert.equal(
    read({
      generation: waiting,
      moduleOptions: {},
      outputs: ["index.mjs"],
      emittedSources: { [next]: [source] },
      rootDir: root,
    })?.emitDir,
    folder(waiting),
  );
  write(path.join(folder(waiting), "lib", "index.js"));
  assert.equal(read(mixed), null, "same name from another generation");
  const alias = path.join(root, "alias");
  fs.symlinkSync(
    folder(published),
    alias,
    process.platform === "win32" ? "junction" : "dir",
  );
  const linked = path.join(alias, "lib", "index.js");
  assert.equal(
    read({ ...complete, emittedSources: { [linked]: [source] } })?.emitDir,
    folder(published),
  );
  assert.deepEqual(read({ ...complete, emittedSources: {} }), {
    ...hit,
    emittedSources: {},
  });
  const foreign = path.join(folder(waiting), "package.json");
  fs.writeFileSync(foreign, "{}");
  for (const change of [
    { outputs: [] },
    { outputs: [output] },
    { outputs: ["../lib/index.js"] },
    { outputs: ["lib/./index.js"] },
    { outputs: ["lib/index.js", "lib/index.js"] },
    { outputs: ["lib/other.js"] },
    { outputs: ["lib/absent.js"], emittedSources: {} },
    { outputs: ["lib/index.js", "lib/absent.js"] },
    { emittedSources: { [foreign]: [source] } },
    { emittedSources: { [output + "\0"]: [source] } },
    { emittedSources: { [output]: [source + "\0"] } },
    { rootDir: root + "\0" },
    { rootDir: "" },
    { rootDir: "src" },
  ])
    assert.equal(
      read({ ...complete, ...change }),
      null,
      JSON.stringify(change),
    );
  for (const generation of [typed, "d".repeat(32)])
    assert.equal(read({ ...complete, generation }), null);
  assert.deepEqual(read(complete), hit);

  // 4. A stale marker must leave admission free to publish a replacement.
  const lock = path.join(root, "entry.lock");
  assert.equal(read(mixed), null);
  assert.equal(
    DependencyBuildAdmission.wait(cache, file, lock, 1_000).outcome,
    "released",
  );
  let builds = 0;
  const acquire = () =>
    DependencyBuildAdmission.run(cache, file, lock, () => {
      ++builds;
      fs.writeFileSync(file, JSON.stringify(complete));
      return hit;
    });
  assert.deepEqual(acquire(), hit);
  assert.deepEqual(acquire(), hit);
  assert.equal(builds, 1);
}
