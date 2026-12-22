import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an input's row comes from one regular file that held still, or from a
 * record that is exactly this subject's.
 *
 * A row is later compared with the disk to decide whether a build may be
 * reused. A torn read, a link taken for its target, an error taken for absence
 * or a foreign record would each make a stale build look current.
 *
 * 1. Rewrite, remove or retarget an input while it is read: the capture fails.
 * 2. Ask for a missing path, a path below a file, a folder and a link.
 * 3. Ask twice in one session with an edit in between: the first row stays.
 * 4. Break one part of a stored record at a time: the file is read again, and an
 *    unchanged capture leaves the record as it is.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session observes real files, folders and links, and its codec counts the reads and edits a file at the moment of a read.
 * @evidence contracts/testing.md#independent-expectations The test writes every text and link, and Node's SHA-256 and native path of the named target give the expected rows.
 * @evidence contracts/testing.md#distinguishing-cases A still file, an intact record and a true absence are accepted; each other row changes one fact alone.
 * @evidence contracts/testing.md#execution-ownership This source unit owns one temporary tree and starts no process.
 */
export function test_runtimeinputcontents_accepts_only_a_file_that_held_still(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-still-file-"));
  const at = (name: string): string => path.join(root, name);
  const digest = (text: string | Buffer): string =>
    crypto.createHash("sha256").update(text).digest("hex");
  const subject = at("tsconfig.json");
  const open = (): PluginContentIdentities.Store => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: at("cache"),
      env: {},
    });
    assert.ok(store);
    return store;
  };
  let reads = 0;
  let meanwhile: (() => void) | undefined;
  const session = (store = open()): RuntimeInputContents.Session =>
    RuntimeInputContents.open(subject, store, {
      name: "counted",
      digest: (bytes) => {
        ++reads;
        meanwhile?.();
        return digest(bytes);
      },
    });
  const row = (file: string): RuntimeInputContents.Row => {
    const contents = session();
    const [observed] = contents.observe([file]);
    contents.close(true);
    return observed!;
  };
  const source = at("source.ts");
  const twin = at("twin.ts");
  fs.writeFileSync(subject, "{}");
  fs.writeFileSync(source, "// source");
  fs.writeFileSync(twin, "// source");

  // 1. What moves while it is read.
  const link = at("link.ts");
  const links = process.platform !== "win32";
  const retarget = (target: string): void => {
    fs.rmSync(link, { force: true });
    fs.symlinkSync(target, link);
  };
  if (links) retarget(source);
  const changes: [name: string, file: string, change: () => void][] = [
    ["rewritten", source, () => fs.writeFileSync(source, "// rewritten")],
    ["removed", source, () => fs.rmSync(source)],
    ...(links
      ? ([["retargeted", link, () => retarget(twin)]] as [
          string,
          string,
          () => void,
        ][])
      : []),
  ];
  for (const [name, file, change] of changes) {
    fs.writeFileSync(source, "// source");
    meanwhile = change;
    assert.throws(() => row(file), /changed during observation/, name);
    meanwhile = undefined;
  }
  fs.writeFileSync(source, "// source");
  if (links) {
    // Another name of the same file moves none of its metadata.
    fs.linkSync(source, at("hard.ts"));
    retarget(source);
    meanwhile = () => retarget(at("hard.ts"));
    assert.throws(() => row(link), /changed during observation/, "renamed");
    meanwhile = undefined;
    fs.rmSync(at("hard.ts"));
  }

  // 2. What a path names.
  const present = (file: string, target: string, text: string): unknown => [
    file,
    fs.realpathSync.native(target),
    digest(text),
  ];
  assert.deepEqual(row(source), present(source, source, "// source"));
  for (const absent of [at("absent.ts"), path.join(source, "below.ts")])
    assert.deepEqual(row(absent), [absent, null, null]);
  fs.mkdirSync(at("folder"));
  assert.throws(() => row(at("folder")), /not a regular file/);
  // A linked directory moves every file below it, which is no link itself.
  fs.mkdirSync(at("other"));
  for (const target of ["folder", "other"]) {
    const below = path.join(at("linked"), "below.ts");
    const physical = path.join(at(target), "below.ts");
    fs.writeFileSync(physical, "// below");
    fs.rmSync(at("linked"), { force: true, recursive: true });
    fs.symlinkSync(at(target), at("linked"), "junction");
    assert.deepEqual(row(below), present(below, physical, "// below"));
  }
  if (links) {
    retarget(source);
    assert.deepEqual(row(link), present(link, source, "// source"));
    retarget(twin);
    assert.deepEqual(
      row(link),
      present(link, twin, "// source"),
      "equal text in another file is another input",
    );
    fs.writeFileSync(twin, "// edited behind the link");
    assert.deepEqual(
      row(link),
      present(link, twin, "// edited behind the link"),
    );
    retarget(link);
    assert.throws(() => row(link), { code: "ELOOP" });
    retarget(at("absent.ts"));
    assert.deepEqual(row(link), [link, null, null]);
  }

  // 3. One session gives one answer per path.
  const contents = session();
  reads = 0;
  const [first] = contents.observe([source]);
  fs.writeFileSync(source, "// edited between two batches");
  assert.deepEqual(contents.observe([source, source]), [first, first]);
  assert.equal(reads, 1);
  contents.close(true);

  // 4. A record is used only when it is this subject's and whole.
  assert.ok(PluginContentIdentities.settle(source, root));
  row(source);
  const record = PluginContentIdentities.recordLocation(
    open(),
    "runtime-input-content-v3:counted",
    subject,
  );
  interface Stored {
    rows: { [file: string]: string[] };
  }
  const entry =
    (change: (stored: string[]) => string[]) =>
    (value: Stored): object => ({
      ...value,
      rows: { [source]: change(value.rows[source]!) },
    });
  const forgeries: [name: string, change: (value: Stored) => object][] = [
    ["intact", (value) => value],
    ["another format", (value) => ({ ...value, format: "other" })],
    ["another version", (value) => ({ ...value, version: "0.0.0-other" })],
    ["another subject", (value) => ({ ...value, subject: twin })],
    ["no rows", (value) => ({ ...value, rows: undefined })],
    ["a longer row", entry((stored) => [...stored, "extra"])],
    ["another path", entry((stored) => [twin, ...stored.slice(1)])],
    ["another stamp", entry((stored) => [stored[0]!, "0:0", stored[2]!])],
    ["a short hash", entry((stored) => [...stored.slice(0, 2), "ab"])],
    ["a torn hash", entry((stored) => [...stored.slice(0, 2), "?".repeat(64)])],
  ];
  const expected = present(source, source, "// edited between two batches");
  for (const [name, change] of forgeries) {
    // The trailing blank tells an untouched record from a rewritten one.
    const text = `${JSON.stringify(
      change(JSON.parse(fs.readFileSync(record, "utf8")) as Stored),
    )} `;
    fs.writeFileSync(record, text);
    fs.utimesSync(record, 1, 1);
    reads = 0;
    assert.deepEqual(row(source), expected, name);
    assert.equal(reads, name === "intact" ? 0 : 1, name);
    assert.equal(
      fs.readFileSync(record, "utf8") === text,
      name === "intact",
      name,
    );
    assert.notEqual(fs.statSync(record).mtimeMs, 1_000, `${name}: used`);
  }
  fs.writeFileSync(record, "{");
  assert.deepEqual(row(source), expected, "a torn record");
}
