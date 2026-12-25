import assert from "node:assert/strict";
import type fs from "node:fs";
import path from "node:path";

import { createFilesystemPathIdentityContext } from "../../../../../packages/ttsc/src/internal/pathIdentity/createFilesystemPathIdentityContext";

/**
 * Verifies the numbers of directory entries only spare physical paths and
 * change no identity.
 *
 * The case probe takes two spellings with one entry number for one entry
 * (samchon/ttsc#2894). A wrong answer would fold two files into one, or take
 * one for two, for every host that compares paths.
 *
 * 1. Ask a modelled Windows namespace for the policy of folders: sensitive ones in
 *    insensitive ones and the reverse, some that hold links alone, and one
 *    whose other spelling is the short name of another entry.
 * 2. Name them by a junction, a symbolic link, a short name, another spelling of a
 *    parent, a share and extended-length paths. Compare keys and physical
 *    paths.
 * 3. Replace a folder a listing showed by a link: the next question follows it.
 * 4. Do all of it where entries have numbers and where they have none. Only the
 *    first asks for fewer physical paths.
 *
 * @evidence contracts/testing.md#behavioral-verification The production context resolves through its supported operations and its public answers are compared.
 * @evidence contracts/testing.md#independent-expectations The authored tree states each folder's policy and each entry's place; the run without numbers repeats every expectation through the physical paths.
 * @evidence contracts/testing.md#distinguishing-cases Each folder differs from its parent or is named in another way, and the trap folder would be misjudged by a probe that trusts an accepted spelling.
 * @evidence contracts/testing.md#execution-ownership One in-process unit on every system; the namespace is a model and no file is touched.
 */
export function test_path_identity_is_the_same_with_and_without_entry_numbers(): void {
  const asked = [true, false].map((numbered) => {
    const model = modelNamespace(numbered);
    const context = () =>
      createFilesystemPathIdentityContext({ ...model, platform: "win32" });

    // 1. and 2.
    const shared = context();
    for (const [folder, sensitive] of [
      ["C:\\", false],
      ["C:\\Users", false],
      ["C:\\Users\\Strict", true],
      ["C:\\USERS\\strict", true],
      ["C:\\tree", true],
      ["C:\\tree\\inner", false],
      ["C:\\links", false],
      ["C:\\links\\Junction", true],
      ["C:\\links\\Symbolic", false],
      ["C:\\trap", true],
      ["C:\\Users\\LONGPR~1", false],
      ["\\\\server\\share", false],
      ["\\\\?\\C:\\tree", true],
      ["\\\\?\\UNC\\server\\share\\docs", false],
    ] as const)
      assert.equal(shared.caseSensitive(folder), sensitive, folder);

    for (const [left, right, same] of [
      [
        "C:\\Users\\Long Project Name\\Src\\Main.ts",
        "C:\\USERS\\long project name\\SRC\\main.TS",
        true,
      ],
      ["C:\\Users\\Strict\\One.ts", "C:\\users\\STRICT\\One.ts", true],
      ["C:\\Users\\Strict\\One.ts", "C:\\Users\\Strict\\one.ts", false],
      ["C:\\tree\\inner\\File.ts", "C:\\tree\\inner\\FILE.ts", true],
      ["C:\\tree\\Src", "C:\\tree\\src", false],
      ["C:\\trap\\prog~1", "C:\\trap\\PROG~1", false],
      // A lexical key keeps the way a path was named.
      ["C:\\links\\Junction\\One.ts", "C:\\Users\\Strict\\One.ts", false],
      ["\\\\?\\C:\\tree\\Src", "C:\\tree\\Src", true],
      ["\\\\server\\share\\Docs", "\\\\?\\UNC\\server\\share\\docs", true],
    ] as const)
      assert.equal(
        shared.lexicalKey(left) === shared.lexicalKey(right),
        same,
        `${left} and ${right}`,
      );

    for (const [location, physical] of [
      [
        "C:\\users\\LONGPR~1\\src\\main.ts",
        "C:\\Users\\Long Project Name\\Src\\Main.ts",
      ],
      ["C:\\links\\junction\\One.ts", "C:\\Users\\Strict\\One.ts"],
      ["C:\\links\\Symbolic\\file.ts", "C:\\tree\\inner\\File.ts"],
      // What does not exist is spelled by the policy of the folder it is due in.
      ["C:\\links\\Junction\\New.ts", "C:\\Users\\Strict\\New.ts"],
      ["C:\\links\\Symbolic\\New.ts", "C:\\tree\\inner\\new.ts"],
      [
        "\\\\?\\UNC\\server\\share\\docs\\Read.md",
        "\\\\server\\share\\Docs\\read.md",
      ],
    ] as const)
      assert.equal(shared.resolve(location).path, physical, location);

    // 3.
    const replaced = context();
    assert.equal(replaced.caseSensitive("C:\\Users"), false);
    model.replaceStrict();
    assert.equal(
      replaced.resolve("C:\\Users\\Strict\\File.ts").path,
      "C:\\tree\\inner\\File.ts",
    );
    assert.equal(replaced.caseSensitive("C:\\Users\\Strict"), false);
    return model.physicalPaths();
  });

  // 4.
  const [numbered, unnumbered] = asked;
  assert.ok(numbered! < unnumbered!, `${numbered} of ${unnumbered}`);
}

type Entry = {
  entries?: Map<string, Entry>;
  ino: bigint;
  sensitive: boolean;
  /** Short names, by the long name each stands for. */
  short: Record<string, string>;
  target?: string;
};

/** A Windows namespace of two volumes, as its native calls would show it. */
function modelNamespace(numbered: boolean) {
  let next = 1n;
  let physicalPaths = 0;
  const entry = (rest: Partial<Entry>): Entry => ({
    ino: next++,
    sensitive: false,
    short: {},
    ...rest,
  });
  const file = (): Entry => entry({});
  const link = (target: string): Entry => entry({ target });
  const folder = (
    entries: Record<string, Entry>,
    rest: Partial<Entry> = {},
  ): Entry => entry({ entries: new Map(Object.entries(entries)), ...rest });
  const sensitive = { sensitive: true };
  const users = folder(
    {
      "Long Project Name": folder({ Src: folder({ "Main.ts": file() }) }),
      Strict: folder({ "One.ts": file() }, sensitive),
    },
    { short: { "Long Project Name": "LONGPR~1" } },
  );
  const volumes = new Map([
    [
      "C:\\",
      folder({
        Users: users,
        tree: folder(
          {
            Src: folder({ "a.ts": file() }),
            src: folder({ "a.ts": file() }),
            inner: folder({ "File.ts": file() }),
          },
          sensitive,
        ),
        links: folder({
          Junction: link("C:\\Users\\Strict"),
          Symbolic: link("C:\\tree\\inner"),
        }),
        // `PROG~1` opens the long name, though `prog~1` is an entry too.
        trap: folder(
          { "prog~1": file(), "Program Files": folder({ "a.ts": file() }) },
          { ...sensitive, short: { "Program Files": "PROG~1" } },
        ),
      }),
    ],
    [
      "\\\\server\\share\\",
      folder({ Docs: folder({ "read.md": file(), "Notes.md": file() }) }),
    ],
  ]);
  const missing = (location: string) =>
    Object.assign(new Error(`missing ${location}`), { code: "ENOENT" });
  const child = (
    { entries, sensitive, short }: Entry,
    name: string,
  ): [string, Entry] | undefined => {
    const all = [...(entries ?? [])];
    const folded = name.toLowerCase();
    return (
      all.find(([own]) => own === name) ??
      (sensitive
        ? undefined
        : all.find(([own]) => own.toLowerCase() === folded)) ??
      all.find(([own]) => short[own]?.toLowerCase() === folded)
    );
  };
  const find = (location: string, follow: boolean): [string, Entry] => {
    const { root } = path.win32.parse(location);
    const volume = volumes.get(root);
    if (volume === undefined) throw missing(location);
    let at: [string, Entry] = [root, volume];
    const names = location.slice(root.length).split("\\").filter(Boolean);
    for (const [index, name] of names.entries()) {
      const found = child(at[1], name);
      if (found === undefined) throw missing(location);
      at = [path.win32.join(at[0], found[0]), found[1]];
      if (at[1].target !== undefined && (follow || index < names.length - 1))
        at = find(at[1].target, true);
    }
    return at;
  };
  return {
    lstat: (location: string): fs.BigIntStats => {
      const [, { entries, ino }] = find(location, false);
      return {
        dev: 1n,
        ino: numbered ? ino : 0n,
        nlink: 1n,
        isDirectory: () => entries !== undefined,
      } as unknown as fs.BigIntStats;
    },
    readdir: (location: string): string[] => [
      ...(find(location, true)[1].entries?.keys() ?? []),
    ],
    realpath: (location: string): string => {
      ++physicalPaths;
      const [physical] = find(location, true);
      // The system can answer for a share with its extended-length spelling.
      return physical.startsWith("\\\\")
        ? `\\\\?\\UNC\\${physical.slice(2)}`
        : physical;
    },
    physicalPaths: () => physicalPaths,
    /** Put a link where a folder stood. */
    replaceStrict: () => users.entries!.set("Strict", link("C:\\tree\\inner")),
  };
}
