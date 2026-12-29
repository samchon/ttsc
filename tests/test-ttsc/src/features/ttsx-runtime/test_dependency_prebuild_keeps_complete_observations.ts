import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeDependencyPrebuild } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeDependencyPrebuild";
import { readDependencyHints } from "../../../../../packages/ttsc/src/launcher/internal/runtime/readDependencyHints";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that only complete project lists replace a run's prebuild hints and
 * that each native path occupies exactly one frame (#3245).
 *
 * 1. Record two dependencies, interrupt a run after one and then complete it.
 * 2. Record an embedded line break in both hint files. Split a live request inside
 *    a character. Deliver repeated events and malformed input.
 * 3. Block the destination rename and check that no staging file survives.
 * 4. Where the system opens a directory, offer one as the request file.
 *
 * @evidence contracts/testing.md#behavioral-verification The real note, request and remember operations write to isolated native directories. A cursor consumes the resulting requests using the launcher's reader.
 * @evidence contracts/testing.md#independent-expectations Only the two completed runs can replace the initial list. A native spelling with embedded line breaks still denotes one project.
 * @evidence contracts/testing.md#distinguishing-cases A nonempty interrupted run differs from a completed run with the same prefix. A partial request waits for its suffix. The cursor skips prior lines and resets on replacement.
 * @evidence contracts/testing.md#execution-ownership This unit uses private directories without a watcher or worker. The project names require no physical files.
 */
export function test_dependency_prebuild_keeps_complete_observations(): void {
  const root = TestProject.tmpdir("ttsx-hints-");
  const run = path.join(root, "run");
  const store = path.join(root, "store");
  const first = path.join(root, "a.json");
  const second = path.join(root, "b.json");
  const multiline = first + "\r\n" + second;
  const notes = path.join(run, RuntimeDependencyPrebuild.USED_FILENAME);
  const requests = path.join(run, RuntimeDependencyPrebuild.REQUESTED_FILENAME);
  fs.mkdirSync(run);
  const remember = (completed: boolean): void =>
    RuntimeDependencyPrebuild.remember({
      runDirs: [run],
      store,
      entry: path.join(root, "main.ts"),
      tsconfig: path.join(root, "tsconfig.json"),
      plugins: undefined,
      completed,
    });
  RuntimeDependencyPrebuild.note(run, second);
  RuntimeDependencyPrebuild.note(run, first);
  remember(true);
  const [name] = fs.readdirSync(store);
  assert.ok(name);
  const record = path.join(store, name);
  const read = (): unknown => JSON.parse(fs.readFileSync(record, "utf8"));
  assert.deepEqual(read(), [first, second]);
  fs.unlinkSync(notes);
  RuntimeDependencyPrebuild.note(run, first);
  remember(false);
  assert.deepEqual(
    read(),
    [first, second],
    "interrupted run replaced the last complete list",
  );
  remember(true);
  assert.deepEqual(read(), [first]);

  fs.unlinkSync(notes);
  RuntimeDependencyPrebuild.note(run, multiline);
  RuntimeDependencyPrebuild.request(run, multiline);
  remember(true);
  assert.deepEqual(read(), [multiline]);
  const cursor = { offset: 0 };
  const receive = (): string[] => {
    const fd = fs.openSync(requests, "r");
    try {
      return readDependencyHints(fd, cursor);
    } finally {
      fs.closeSync(fd);
    }
  };
  const other = path.join(root, "\u00e9.json");
  const partial = Buffer.from(other + "\n");
  const split = partial.lastIndexOf(0xc3) + 1;
  const before = fs.statSync(requests).size;
  fs.appendFileSync(requests, partial.subarray(0, split));
  assert.deepEqual(receive(), [multiline]);
  assert.equal(cursor.offset, before);
  assert.deepEqual(receive(), []);
  fs.appendFileSync(requests, partial.subarray(split));
  fs.appendFileSync(requests, Buffer.from([0xff, 10]));
  RuntimeDependencyPrebuild.request(run, first);
  assert.deepEqual(receive(), [other, first]);
  assert.equal(cursor.offset, fs.statSync(requests).size);
  assert.deepEqual(receive(), []);
  fs.renameSync(requests, requests + ".old");
  for (let i = 0; i < 8; ++i) RuntimeDependencyPrebuild.request(run, second);
  assert.deepEqual(receive(), Array(8).fill(second));
  fs.writeFileSync(requests, first + "\n");
  assert.deepEqual(receive(), [first]);
  for (const damaged of [first, '"incomplete\n', "relative\n"]) {
    fs.writeFileSync(notes, damaged);
    remember(true);
    assert.deepEqual(read(), [multiline]);
  }

  if (process.platform !== "win32") {
    const directory = fs.openSync(run, "r");
    try {
      assert.throws(
        () => readDependencyHints(directory),
        /invalid dependency hint file/,
      );
    } finally {
      fs.closeSync(directory);
    }
  }

  fs.unlinkSync(record);
  fs.mkdirSync(record);
  fs.unlinkSync(notes);
  RuntimeDependencyPrebuild.note(run, second);
  remember(true);
  assert.deepEqual(fs.readdirSync(store), [name]);
  assert.ok(fs.statSync(record).isDirectory());
}
