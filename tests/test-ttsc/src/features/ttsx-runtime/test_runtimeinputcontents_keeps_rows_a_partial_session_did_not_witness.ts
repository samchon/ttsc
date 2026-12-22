import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a content session that witnessed only part of its population keeps
 * the rows it did not witness.
 *
 * A replay stops at the first input that moved, so its session witnesses a few
 * files of thousands. Publishing only those rows dropped every other one, and
 * the next capture read every file of the project again (samchon/ttsc#1859). A
 * session that witnessed the whole population still replaces the record, so
 * rows of files no longer selected leave it.
 *
 * 1. Record three files with a complete session.
 * 2. Witness one of them, changed, in a partial session.
 * 3. Record a smaller population with a complete session.
 * 4. Capture two projects that select from one shared library directory: require
 *    the second to read only files neither project read (samchon/ttsc#2205), and
 *    an edited library file to be read again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production session writes its record into a real content store; the record file's rows are read back directly.
 * @evidence contracts/testing.md#independent-expectations The authored files decide which rows must exist after each session: three, still three after the partial one with the changed file's new hash, then two.
 * @evidence contracts/testing.md#distinguishing-cases A complete session, a partial session that changed one row and a complete session over fewer files separate merging from replacing. Two projects with one common and one own library file separate a shared record from a per-project one.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export; the test owns its temporary project and cache and removes them in finally.
 */
export function test_runtimeinputcontents_keeps_rows_a_partial_session_did_not_witness(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-partial-rows-")),
  );
  try {
    const files = ["a.ts", "b.ts", "c.ts"].map((name) => path.join(root, name));
    for (const file of files) fs.writeFileSync(file, `// ${file}\n`);
    const subject = path.join(root, "tsconfig.json");
    const open = () => {
      // A row is kept only for a file whose stamps end before the store's
      // clock reference, so the clock first leaves the tick of the last write.
      nextFilesystemTick();
      const store = PluginContentIdentities.open({
        projectRoot: root,
        cacheDir: path.join(root, "cache"),
        env: {},
      });
      assert.ok(store);
      return store;
    };
    const rows = (store: PluginContentIdentities.Store) =>
      Object.keys(
        JSON.parse(
          fs.readFileSync(
            PluginContentIdentities.recordLocation(
              store,
              "runtime-input-content-v3:raw",
              subject,
            ),
            "utf8",
          ),
        ).rows,
      ).sort();

    let store = open();
    let session = RuntimeInputContents.open(subject, store);
    session.observe(files);
    session.close(true);
    assert.deepEqual(rows(store), [...files].sort());

    fs.writeFileSync(files[0]!, "// changed\n");
    store = open();
    session = RuntimeInputContents.open(subject, store);
    session.observe([files[0]!]);
    session.close();
    assert.deepEqual(
      rows(store),
      [...files].sort(),
      "a partial session keeps the rows it did not witness",
    );

    store = open();
    session = RuntimeInputContents.open(subject, store);
    session.observe(files.slice(0, 2));
    session.close(true);
    assert.deepEqual(
      rows(store),
      files.slice(0, 2).sort(),
      "a complete session drops rows of files it no longer selects",
    );

    // Two projects of one store select different files of one library.
    const library = path.join(root, "library");
    fs.mkdirSync(library);
    const libs = ["es5.d.ts", "dom.d.ts"].map((name) =>
      path.join(library, name),
    );
    for (const lib of libs) fs.writeFileSync(lib, `// ${lib}\n`);
    store = open();
    const capture = (project: string, selected: string[]): string[] => {
      const read: string[] = [];
      const contents = RuntimeInputContents.open(
        path.join(root, project),
        store,
        {
          name: "counted",
          digest: (bytes) => {
            read.push(bytes.toString().trim().slice("// ".length));
            return crypto.createHash("sha256").update(bytes).digest("hex");
          },
        },
        false,
        library,
      );
      contents.observe(selected);
      contents.close(true);
      return read;
    };
    const first = [files[1]!, libs[0]!];
    const second = [files[2]!, ...libs];
    assert.deepEqual(capture("first.json", first), first);
    assert.deepEqual(
      capture("second.json", second),
      [files[2]!, libs[1]!],
      "another project reads only what no project has read",
    );
    assert.deepEqual(capture("first.json", first), []);
    assert.deepEqual(
      capture("second.json", second),
      [],
      "a complete session of one project keeps the library rows of another",
    );
    fs.writeFileSync(libs[0]!, `// ${libs[0]!} \n`);
    store = open();
    assert.deepEqual(
      capture("second.json", second),
      [libs[0]!],
      "an edited library file is read again",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}
