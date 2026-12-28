import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a capture reads the bytes of only the files whose own proof moved,
 * and of every file written since its clock reference.
 *
 * One aggregate proof over the selected population was discarded by any single
 * change in it, so one edited source made every capture read and hash every
 * selected file again, in every project that reached it (samchon/ttsc#1852).
 *
 * 1. Capture three sources twice, each time under a newly opened store.
 * 2. Edit one source, add a fourth, then stop selecting one. Edit another without
 *    a change of its size and modification time.
 * 3. Write a source after the store's reference, give it an old modification time,
 *    and capture it twice.
 * 4. Capture library aliases in two projects, edit between observations and
 *    compare with a neighboring directory.
 *
 * @evidence contracts/testing.md#behavioral-verification The production capture runs over real files under independently opened stores, and its codec counts the bytes it is handed.
 * @evidence contracts/testing.md#independent-expectations The authored sequence fixes the expected reads: three files never seen, none unchanged, the one edited, the one added, and none when a file merely leaves the population. Hashes are Node's SHA-256 of the authored text.
 * @evidence contracts/testing.md#distinguishing-cases First sight, full reuse, one edit among unchanged files, one addition, one removal, an edit under the old size and modification time and a file no clock can order distinguish a per-file proof from a shared or a premature one.
 * @evidence contracts/testing.md#execution-ownership The case owns one temporary project and starts no process.
 */
export function test_runtimeinputcontents_reads_only_the_files_that_changed(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-content-rows-"),
  );
  const file = (name: string): string => path.join(root, name);
  const digest = (text: string | Buffer): string =>
    crypto.createHash("sha256").update(text).digest("hex");
  const subject = file("tsconfig.json");
  const open = (): PluginContentIdentities.Store => {
    const store = PluginContentIdentities.open({
      projectRoot: root,
      cacheDir: file("cache"),
      env: process.env,
    });
    assert.ok(store);
    return store;
  };
  let reads = 0;
  const capture = (
    names: string[],
    store: PluginContentIdentities.Store,
  ): Record<string, string | null> => {
    reads = 0;
    const session = RuntimeInputContents.open(subject, store, {
      name: "counted",
      digest: (bytes) => {
        ++reads;
        return digest(bytes);
      },
    });
    const rows = session.observe(names.map(file));
    session.close(true);
    return Object.fromEntries(
      rows.map(([name, , hash]) => [path.basename(name), hash]),
    );
  };
  const texts: Record<string, string> = {};
  const write = (name: string, text: string): void => {
    texts[name] = text;
    fs.writeFileSync(file(name), text);
  };
  fs.writeFileSync(subject, "{}");
  for (const name of ["a.ts", "b.ts", "c.ts"]) write(name, `// ${name}`);
  fs.utimesSync(file("a.ts"), 1, 1);
  for (const [edited, names, expected] of [
    ["c.ts", ["a.ts", "b.ts", "c.ts"], 3],
    [undefined, ["a.ts", "b.ts", "c.ts"], 0],
    ["b.ts", ["a.ts", "b.ts", "c.ts"], 1],
    ["d.ts", ["a.ts", "b.ts", "c.ts", "d.ts"], 1],
    [undefined, ["a.ts", "b.ts", "d.ts"], 0],
  ] as const) {
    if (edited !== undefined) {
      write(edited, `// ${edited}, edited before ${names.length} reads`);
      assert.ok(PluginContentIdentities.settle(file(edited), root));
    }
    assert.deepEqual(
      capture([...names], open()),
      Object.fromEntries(names.map((name) => [name, digest(texts[name]!)])),
    );
    assert.equal(reads, expected, `${edited} of ${names.join(" ")}`);
  }

  // An edit can keep the size and set the modification time back.
  write("a.ts", texts["a.ts"]!.toUpperCase());
  fs.utimesSync(file("a.ts"), 1, 1);
  assert.ok(PluginContentIdentities.settle(file("a.ts"), root));
  assert.deepEqual(capture(["a.ts"], open()), {
    "a.ts": digest(texts["a.ts"]!),
  });
  assert.equal(reads, 1, "an edit that shows only in the change stamp");

  // Its change stamp, which nobody can set back, still lies after the reference.
  const store = open();
  write("fresh.ts", "// fresh");
  fs.utimesSync(file("fresh.ts"), new Date(1000), new Date(1000));
  for (let turn = 0; turn < 2; turn++) {
    capture(["fresh.ts"], store);
    assert.equal(reads, 1, "a fresh file is read every time");
  }

  // A shared file is read for the first project alone, whatever it calls it.
  const library = file("lib");
  for (const name of ["lib/one.d.ts", "library/two.d.ts"]) {
    fs.mkdirSync(path.dirname(file(name)));
    fs.writeFileSync(file(name), `// ${name}`);
  }
  assert.ok(PluginContentIdentities.settle(file("library/two.d.ts"), root));
  fs.symlinkSync(library, file("linked"), "junction");
  for (const [project, names, expected] of [
    ["one", ["lib/one.d.ts", "linked/one.d.ts"], 1],
    ["two", ["linked/one.d.ts"], 0],
    ["one", ["library/two.d.ts"], 1],
    ["two", ["library/two.d.ts"], 1],
    ["edit", ["lib/new.d.ts", "linked/new.d.ts"], 2],
  ] as const) {
    if (project === "edit") {
      write("lib/new.d.ts", "before");
      assert.ok(PluginContentIdentities.settle(file("lib/new.d.ts"), root));
    }
    reads = 0;
    const session = RuntimeInputContents.open(
      file(`${project}.json`),
      open(),
      {
        name: "counted",
        digest: (bytes) => {
          ++reads;
          return digest(bytes);
        },
      },
      false,
      library,
    );
    for (const name of names) {
      const physical = name.replace(/^linked\//, "lib/");
      if (name === "linked/new.d.ts") write(physical, "after");
      assert.deepEqual(session.observe([file(name)]), [
        [
          file(name),
          file(physical),
          digest(texts[physical] ?? `// ${physical}`),
        ],
      ]);
    }
    session.close();
    assert.equal(reads, expected, `${project}: ${names.join(" ")}`);
  }
}
