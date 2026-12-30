import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeProjectMarker } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeProjectMarker";
import { systemRuntimeRunCanChange } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunCanChange";
import { systemRuntimeRunTree } from "../../../../../packages/ttsc/src/launcher/internal/runtime/systemRuntimeRunTree";

/**
 * Verifies a system run tree may be removed only when each project marker in it
 * is an output its own compiler wrote and nothing changed since.
 *
 * A program that imports a `package.json` has it copied into the run, so a
 * marker alone cannot forbid cleanup. A marker someone else placed there is a
 * project, and removing it would delete a user's files.
 *
 * 1. Classify an absent run, a run without markers and a run without a guard.
 * 2. Emit a reformatted marker in the entry's output and in a dependency
 *    generation, and record its provenance.
 * 3. Change the output, the source or the record, or add another marker: the tree
 *    is protected, and restoring it accepts the tree again.
 * 4. Put a folder, a second name or damaged text in the place of a record, and a
 *    folder in the place of a marker. On Linux, add a name that is no text.
 *
 * @evidence contracts/testing.md#behavioral-verification The production classification reads real runs, records and marker bytes under the production guard.
 * @evidence contracts/testing.md#independent-expectations Each authored change breaks one part of the recorded pair, so exactly the untouched tree is removable.
 * @evidence contracts/testing.md#distinguishing-cases Absent, unguarded, ordinary, proved, edited output, edited source, missing record, foreign generation, foreign marker and a run outside the cache are separate. A record that is a folder, is linked twice, does not parse or holds no object proves nothing.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one temporary tree, removes it and starts no process.
 */
export function test_system_runtime_run_tree_accepts_only_proved_markers(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-run-tree-")),
  );
  try {
    const runtime = path.join(root, "runtime");
    const project = path.join(root, "consumer");
    const run = path.join(runtime, "project", "run");
    const write = (file: string, text: string): string => {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, text);
      return file;
    };
    const classify = (directory = run) =>
      systemRuntimeRunTree(directory, (candidate) =>
        systemRuntimeRunCanChange(candidate, runtime, [project]),
      );
    const source = write(
      path.join(project, "data", "package.json"),
      '{"private":true,"name":"copied"}\n',
    );
    fs.mkdirSync(runtime);
    assert.equal(classify(), "ordinary", "an absent run can be claimed");
    assert.equal(classify(path.join(root, "outside")), "protected");
    const emitDir = path.join(run, "fs", "emit");
    write(path.join(emitDir, "main.js"), "exports.value = 1;");
    assert.equal(classify(), "ordinary");

    // The compiler prints JSON its own way, so the bytes differ.
    const printed = '{\n    "private": true,\n    "name": "copied"\n}\n';
    const record = (directory: string, file: string, fields: object) => {
      const output = write(
        path.join(directory, "data", "package.json"),
        printed,
      );
      const emittedSources = { [output]: [source] };
      const text = JSON.stringify({
        ...fields,
        emittedSources,
        emittedProjectMarkers: RuntimeProjectMarker.capture(
          directory,
          emittedSources,
        ),
      });
      write(file, text);
      return { output, file, text };
    };
    const entry = record(emitDir, path.join(run, "runtime-manifest.json"), {
      depCacheDir: path.join(run, "deps"),
      emitDir,
    });
    const key = "a".repeat(16);
    const generation = "b".repeat(32);
    const dependency = record(
      path.join(run, "deps", key, `gen-${generation}`),
      path.join(run, "deps", `${key}.json`),
      { generation },
    );
    assert.equal(classify(), "emitted-marker");

    const original = fs.readFileSync(source, "utf8");
    for (const [name, file, text] of [
      ["an edited output", entry.output, '{"name":"new-project"}\n'],
      ["an edited dependency output", dependency.output, "{}\n"],
      ["an edited source", source, "{}\n"],
      ["a record without the output", entry.file, "{}"],
      [
        "another generation's record",
        dependency.file,
        dependency.text.replace(generation, "c".repeat(32)),
      ],
    ] as const) {
      const before = fs.readFileSync(file, "utf8");
      fs.writeFileSync(file, text);
      assert.equal(classify(), "protected", name);
      fs.writeFileSync(file, before);
      assert.equal(classify(), "emitted-marker", `${name}, restored`);
    }
    assert.equal(fs.readFileSync(source, "utf8"), original);

    // A record that cannot be read as the run's own proves no marker.
    const alias = path.join(root, "alias.json");
    for (const [name, replace, restore] of [
      ["no JSON", () => write(entry.file, "{"), () => undefined],
      ["no object", () => write(entry.file, "null"), () => undefined],
      [
        "a folder",
        () => {
          fs.rmSync(entry.file);
          fs.mkdirSync(entry.file);
        },
        () => fs.rmdirSync(entry.file),
      ],
      [
        "a file with a second name",
        () => fs.linkSync(entry.file, alias),
        () => fs.rmSync(alias),
      ],
    ] as const) {
      replace();
      assert.equal(classify(), "protected", `the record is ${name}`);
      restore();
      write(entry.file, entry.text);
      assert.equal(classify(), "emitted-marker", `${name}, restored`);
    }
    const folder = path.join(emitDir, "tsconfig.json");
    fs.mkdirSync(folder);
    assert.equal(classify(), "protected", "a folder named as a marker");
    fs.rmdirSync(folder);
    if (process.platform === "linux") {
      // Its text names another entry, so nothing can be said about this one.
      const undecodable = Buffer.concat([
        Buffer.from(path.join(emitDir, "note-")),
        Buffer.from([0xff]),
      ]);
      fs.writeFileSync(undecodable, "");
      assert.equal(classify(), "protected", "a name that is no text");
      fs.rmSync(undecodable);
    }
    assert.equal(classify(), "emitted-marker");
    write(path.join(run, "go.work"), "go 1.24.0\n");
    assert.equal(classify(), "protected", "a project in the run");
    assert.equal(
      systemRuntimeRunTree(run),
      "ordinary",
      "an explicit cache is the caller's",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
