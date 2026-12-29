import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import type fs from "node:fs";

import { nativeInputPredicateState } from "../../../../../packages/ttsc/src/compiler/internal/input/nativeInputPredicateState";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";

type Filesystem = Parameters<typeof nativeInputPredicateState>[2];
type Kind = Parameters<typeof nativeInputPredicateState>[1];
type Entry = "directory" | "file" | "symlink" | "other";

/**
 * Verifies a native input predicate encodes what the compiler's host recorded.
 *
 * The Go host writes a digest of an input, and a later build compares it with a
 * digest of its own. One differing byte makes every reuse fail, and a failure
 * that reads as absence would accept a changed input.
 *
 * 1. Compare the digest of each kind of entry with its written encoding.
 * 2. List one directory as Windows and as POSIX give it, with links in it.
 * 3. Take away one ability or fail one call, and require no answer.
 *
 * @evidence contracts/testing.md#behavioral-verification The production observer answers over supplied entries, links and errors.
 * @evidence contracts/testing.md#independent-expectations Every digest is taken of bytes written out in the case, in the order of their first bytes.
 * @evidence contracts/testing.md#distinguishing-cases Absence differs from a refused call for each kind, and a link differs from its target. A name that is no UTF-8 keeps its bytes on POSIX.
 * @evidence contracts/testing.md#execution-ownership In-process calls over an authored filesystem.
 */
export function test_native_input_predicates_encode_each_kind_of_entry(): void {
  const digest = (bytes: string | Buffer): string =>
    createHash("sha256").update(bytes).digest("hex");
  const failure = (code: string) => (): never => {
    throw Object.assign(new Error(code), { code });
  };
  const of = (kind: Entry) => ({
    isDirectory: () => kind === "directory",
    isFile: () => kind === "file",
    isSymbolicLink: () => kind === "symlink",
  });
  const entry = <Name>(name: Name, kind: Entry) => ({ name, ...of(kind) });
  const filesystem = (fields: Partial<Filesystem>): Filesystem => ({
    platform: "linux",
    lstat: () => assert.fail("lstat"),
    readFile: () => assert.fail("readFile"),
    readdir: () => assert.fail("readdir"),
    realpath: (file) => file,
    stat: () => assert.fail("stat"),
    ...fields,
  });
  const ledger = new TestFailureLedger();
  const file = "/work/input";

  // 1. One entry.
  const kindOf = (kind: Entry) => () => of(kind) as unknown as fs.BigIntStats;
  const target = (kind: Entry) => () => of(kind) as unknown as fs.Stats;
  const content = () => Buffer.from("text");
  for (const [label, kind, fields, encoding] of [
    ["the bytes of a file", "file", { readFile: content }, "text"],
    [
      "an optional file",
      "optional-file",
      { readFile: content, stat: target("file") },
      "file\0text",
    ],
    [
      "a directory where a file is optional",
      "optional-file",
      { stat: target("directory") },
      "missing\0",
    ],
    [
      "no optional file",
      "optional-file",
      { stat: failure("ENOENT") },
      "missing\0",
    ],
    ["an entry of a file", "entry", { lstat: kindOf("file") }, "file\0"],
    [
      "an entry of a directory",
      "entry",
      { lstat: kindOf("directory") },
      "directory\0",
    ],
    ["an entry of a socket", "entry", { lstat: kindOf("other") }, "other\0"],
    [
      "an entry of a link",
      "entry",
      { lstat: kindOf("symlink"), readlink: () => Buffer.from("../target") },
      "symlink\0../target",
    ],
    [
      "no entry below a file",
      "entry",
      { lstat: failure("ENOTDIR") },
      "missing\0",
    ],
  ] satisfies [string, Kind, Partial<Filesystem>, string][])
    ledger.row(label, () =>
      assert.deepEqual(
        nativeInputPredicateState(file, kind, filesystem(fields)),
        { digest: digest(encoding), realpath: file },
      ),
    );
  ledger.row("an absent physical path", () =>
    assert.deepEqual(
      nativeInputPredicateState(
        file,
        "entry",
        filesystem({ lstat: failure("ENOENT"), realpath: failure("ENOENT") }),
      ),
      { digest: digest("missing\0"), realpath: null },
    ),
  );
  ledger.row("bytes the caller has read already", () =>
    assert.equal(
      nativeInputPredicateState(file, "file", filesystem({}), {
        readFile: () => Buffer.from("read before"),
      })?.digest,
      digest("read before"),
    ),
  );

  // 2. One directory.
  const followed: string[] = [];
  const windows: Partial<Filesystem> = {
    platform: "win32",
    readdir: () =>
      [
        entry("s", "other"),
        entry("link", "symlink"),
        entry("b", "directory"),
        entry("a", "file"),
      ] as fs.Dirent[],
    readlink: (link) => {
      followed.push(link.toString());
      return Buffer.from("..\\target");
    },
  };
  ledger.row("a directory of Windows", () => {
    assert.equal(
      nativeInputPredicateState("C:\\work", "directory", filesystem(windows))
        ?.digest,
      digest(
        "a\0file\0\0b\0directory\0\0link\0symlink\0..\\target\0s\0other\0",
      ),
    );
    assert.deepEqual(followed, ["C:\\work\\link"]);
  });
  const byte = Buffer.from([0xff]);
  const linked: (string | Buffer)[] = [];
  const posix: Partial<Filesystem> = {
    readdirRaw: () =>
      [
        entry(byte, "symlink"),
        entry(Buffer.from("d"), "directory"),
        entry(Buffer.from("c"), "other"),
        entry(Buffer.from("a"), "file"),
      ] as fs.Dirent<Buffer>[],
    readlink: (link) => {
      linked.push(link);
      return byte;
    },
  };
  ledger.row("a directory of POSIX", () => {
    assert.equal(
      nativeInputPredicateState("/work", "directory", filesystem(posix))
        ?.digest,
      digest(
        Buffer.concat([
          Buffer.from("a\0file\0\0c\0other\0\0d\0directory\0\0"),
          byte,
          Buffer.from("\0symlink\0"),
          byte,
        ]),
      ),
    );
    assert.deepEqual(linked, [Buffer.concat([Buffer.from("/work/"), byte])]);
  });

  // 3. No answer. The stage names what a trace of a refused directory shows.
  for (const [label, kind, fields, stage] of [
    [
      "an unreadable physical path",
      "file",
      { realpath: failure("EACCES") },
      "realpath",
    ],
    [
      "an unreadable optional file",
      "optional-file",
      { stat: failure("EACCES") },
      undefined,
    ],
    ["an unreadable entry", "entry", { lstat: failure("EACCES") }, undefined],
    [
      "a link nothing can read",
      "entry",
      { lstat: kindOf("symlink") },
      "readlink-unavailable",
    ],
    [
      "a Windows directory nothing can list",
      "directory",
      { ...windows, readdir: failure("EACCES") },
      "directory-read",
    ],
    [
      "a Windows directory with a link nothing can read",
      "directory",
      { ...windows, readlink: undefined },
      "readlink-unavailable",
    ],
    [
      "a Windows directory with a link that fails",
      "directory",
      { ...windows, readlink: failure("EACCES") },
      "directory-link",
    ],
    [
      "a POSIX directory without its bytes",
      "directory",
      { ...posix, readdirRaw: undefined },
      "raw-directory-unavailable",
    ],
    [
      "a POSIX directory with a link nothing can read",
      "directory",
      { ...posix, readlink: undefined },
      "readlink-unavailable",
    ],
    [
      "a POSIX directory with a link that fails",
      "directory",
      { ...posix, readlink: failure("ENOENT") },
      "directory-link",
    ],
    ["a kind this version does not know", "socket" as Kind, {}, undefined],
  ] satisfies [string, Kind, Partial<Filesystem>, string | undefined][])
    ledger.row(label, () => {
      const stages: string[] = [];
      assert.equal(
        nativeInputPredicateState(file, kind, filesystem(fields), {
          refuse: (at) => stages.push(at),
        }),
        undefined,
      );
      assert.deepEqual(stages, stage === undefined ? [] : [stage]);
    });
  ledger.row("another physical path than the caller expects", () => {
    const stages: string[] = [];
    assert.equal(
      nativeInputPredicateState(file, "file", filesystem({}), {
        realpath: (value) => value !== file,
        refuse: (at) => stages.push(at),
      }),
      undefined,
    );
    assert.deepEqual(stages, ["physical-identity"]);
  });
  ledger.throwIfFailed("native input predicates");
}
