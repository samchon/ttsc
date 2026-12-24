import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readPosixDirectoryEntries } from "../../../../../packages/ttsc/src/plugin/internal/source/readPosixDirectoryEntries";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the listing of a directory keeps every name as bytes and tells its
 * kind under Node and under Bun, whose typed listing omits the names.
 *
 * 1. List one directory as either runtime does.
 * 2. Under Bun, let an entry vanish between the listing and its lookup, let the
 *    whole directory vanish, and let a lookup fail.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reader lists a real directory as each runtime does; its two reads are native and only their moment or failure is supplied.
 * @evidence contracts/testing.md#independent-expectations Authored directory and Go file entries supply the expected name bytes and kinds before a transient sibling is removed.
 * @evidence contracts/testing.md#distinguishing-cases Both listings preserve both kinds and an invalid UTF-8 byte wherever the volume admits one. Windows and volumes returning EILSEQ use an ASCII name instead. A vanished child leaves the others present, a vanished parent reports ENOENT, and other kind errors fail the read.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over its own temporary directory; it replaces nothing global.
 */
export function test_posix_directory_entries_keep_byte_names_with_bun(): void {
  const root = TestProject.tmpdir("ttsc-byte-entries-");
  const place = (name: Buffer): Buffer =>
    Buffer.concat([Buffer.from(root + path.sep), name]);
  TestProject.writeFiles(root, {
    "directory/entry.go": "package fixture",
    "main.go": "package fixture",
  });
  let byteName = Buffer.from([0xff]);
  if (process.platform === "win32") byteName = Buffer.from("file");
  try {
    fs.writeFileSync(place(byteName), "");
  } catch (error) {
    // UTF-8-only volumes, such as APFS, refuse the raw name.
    if ((error as NodeJS.ErrnoException).code !== "EILSEQ") throw error;
    byteName = Buffer.from("file");
    fs.writeFileSync(place(byteName), "");
  }
  try {
    examine(root, byteName);
  } finally {
    // A recursive removal cannot name the raw entry.
    fs.unlinkSync(place(byteName));
  }
}

function examine(root: string, byteName: Buffer): void {
  const bun = {
    bun: true,
    names: (directory: Buffer): Buffer[] =>
      fs.readdirSync(directory, { encoding: "buffer" }),
    kind: (entry: Buffer): fs.Stats => fs.lstatSync(entry),
  };
  const kinds = (
    entries: ReturnType<typeof readPosixDirectoryEntries>,
  ): string[] =>
    entries
      .map((entry) =>
        [
          entry.name.toString("hex"),
          entry.isDirectory(),
          entry.isFile(),
          entry.isSymbolicLink(),
        ].join(" "),
      )
      .sort();
  const hex = (name: string): string => Buffer.from(name).toString("hex");
  const expected = [
    `${hex("directory")} true false false`,
    `${hex("main.go")} false true false`,
    `${byteName.toString("hex")} false true false`,
  ].sort();
  for (const spelling of [root, Buffer.from(root), `${root}/`]) {
    assert.deepEqual(kinds(readPosixDirectoryEntries(spelling, bun)), expected);
    assert.deepEqual(
      kinds(readPosixDirectoryEntries(spelling, { ...bun, bun: false })),
      expected,
    );
  }

  const transient = path.join(root, "transient.go");
  fs.writeFileSync(transient, "");
  assert.deepEqual(
    kinds(
      readPosixDirectoryEntries(root, {
        ...bun,
        names: (directory) => {
          const names = bun.names(directory);
          fs.unlinkSync(transient);
          return names;
        },
      }),
    ),
    expected,
  );
  const removed = path.join(root, "directory");
  assert.throws(
    () =>
      readPosixDirectoryEntries(removed, {
        ...bun,
        names: (directory) => {
          const names = bun.names(directory);
          fs.rmSync(removed, { recursive: true });
          return names;
        },
      }),
    { code: "ENOENT" },
  );
  for (const code of ["EACCES", "ENOTDIR"]) {
    const failure = Object.assign(new Error(code), { code });
    assert.throws(
      () =>
        readPosixDirectoryEntries(root, {
          ...bun,
          kind: (entry) => {
            if (entry.subarray(-7).equals(Buffer.from("main.go")))
              throw failure;
            return bun.kind(entry);
          },
        }),
      (error) =>
        code === "EACCES"
          ? error === failure
          : error instanceof Error && error.cause === failure,
    );
  }
}
