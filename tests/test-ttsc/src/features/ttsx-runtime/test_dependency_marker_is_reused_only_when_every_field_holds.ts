import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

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
 * 3. Name another generation, one without JavaScript and one that is absent.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader runs over written markers and generation folders; its hit with every returned field, or its miss, is the observed result.
 * @evidence contracts/testing.md#independent-expectations The marker's written schema decides each row. The generation's files never change between the rows, so a miss can only come from the changed field.
 * @evidence contracts/testing.md#distinguishing-cases Each field is broken alone beside the complete marker, which hits again at the end. A name that leads back to the valid folder separates its syntax from its existence. JavaScript in a nested folder counts, and a folder named like a script does not.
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
    moduleOptions: { module: "commonjs", target: "es2022" },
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
  const { target: _, ...module } = complete.moduleOptions;
  assert.deepEqual(read({ ...complete, moduleOptions: module }), {
    ...hit,
    moduleOptions: module,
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
    { moduleOptions: { target: 1 } },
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
  assert.equal(
    read({ ...complete, generation: waiting })?.emitDir,
    folder(waiting),
  );
  for (const generation of [typed, "d".repeat(32)])
    assert.equal(read({ ...complete, generation }), null);
  assert.deepEqual(read(complete), hit);
}
