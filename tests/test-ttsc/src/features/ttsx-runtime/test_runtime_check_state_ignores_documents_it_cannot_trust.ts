import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeIncrementalState } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeIncrementalState";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/** The size above which neither document is stored or read. */
const LIMIT = 64 * 1024 * 1024;

/**
 * Verifies kept check state is read only from a whole document of its own
 * format, and that a store which cannot be written costs no more than the
 * state.
 *
 * A check that starts from a foreign document reports nothing about the files
 * it believes checked. The next build then succeeds with errors in them.
 *
 * 1. Persist both documents, and read each one back.
 * 2. Change one fact of a document at a time. A seed and a session start empty.
 * 3. Persist without state, with state over the limit, below a file and into a
 *    store that may not change.
 * 4. Open a session in a missing folder, and ask for a seed from nowhere.
 *
 * @evidence contracts/testing.md#behavioral-verification The production store writes and reads real files, and the seeded folders are listed.
 * @evidence contracts/testing.md#independent-expectations Every changed document is built here from the stored one, with its digest recomputed where only its content is wrong.
 * @evidence contracts/testing.md#distinguishing-cases Each document differs from the accepted one in its kind, size, format, digest, shape or one member.
 * @evidence contracts/testing.md#execution-ownership A unit over one private folder that starts no process. Oversized files are sparse.
 */
export function test_runtime_check_state_ignores_documents_it_cannot_trust(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-untrusted-"));
  const folder = (name: string): string => {
    const directory = path.join(root, name);
    fs.mkdirSync(directory, { recursive: true });
    return directory;
  };
  const from = folder("from");
  const to = folder("to");
  const store = {
    directory: path.join(root, "store"),
    identity: "same",
    key: "entry",
  };
  const sourceBuildInfoFile = path.join(
    from,
    RuntimeIncrementalState.BUILD_INFO_FILENAME,
  );
  fs.writeFileSync(sourceBuildInfoFile, '{"version":"7.1.2"}');
  const target = path.join(to, RuntimeIncrementalState.BUILD_INFO_FILENAME);

  // 1. Both documents.
  const open = (changes: Partial<typeof store> = {}) => {
    const session = RuntimeIncrementalState.prepareCheckSession({
      ...store,
      ...changes,
      projectRoot: root,
      runDir: root,
    });
    assert.ok(session);
    return session;
  };
  const producer = open();
  fs.writeFileSync(path.join(producer.dir, "lint-state.json"), "linted");
  assert.equal(producer.persist(), true);
  producer.cleanup();
  const persist = (changes: object = {}): boolean =>
    RuntimeIncrementalState.persistCheckBuildInfo({
      ...store,
      sourceBuildInfoFile,
      sourceDir: from,
      ...changes,
    });
  assert.equal(persist(), true);
  const documents = fs
    .readdirSync(store.directory)
    .map((name) => path.join(store.directory, name));
  const document = (kind: RegExp): string =>
    documents.find((file) => kind.test(path.basename(file)))!;
  const reads = [
    {
      file: document(/tsgo/),
      name: "build info",
      read: (): boolean => {
        fs.rmSync(target, { force: true });
        const seeded = RuntimeIncrementalState.seedCheckOnlyBuildInfo({
          ...store,
          targetDir: to,
        });
        assert.equal(fs.existsSync(target), seeded);
        return seeded;
      },
    },
    {
      file: document(/^entry\.incremental-check/),
      name: "session",
      read: (): boolean => {
        const session = open();
        const names = fs.readdirSync(session.dir);
        session.cleanup();
        return names.length !== 0;
      },
    },
  ];
  assert.equal(documents.length, reads.length);

  // 2. One changed fact each.
  const ledger = new TestFailureLedger();
  for (const { file, name, read } of reads) {
    const text = fs.readFileSync(file, "utf8");
    const [first, payload] = text.split(/\n(.*)/s) as [string, string];
    const header = JSON.parse(first) as { format: string; hash: string };
    const entry = JSON.parse(payload) as Record<string, unknown>;
    const signed = (content: string, change: object = {}): string =>
      `${JSON.stringify({
        ...header,
        hash: createHash("sha256").update(content).digest("hex"),
        ...change,
      })}\n${content}`;
    const place = (content: string) => (): void =>
      fs.writeFileSync(file, content);
    const row = (label: string, change: () => void, expected: boolean): void =>
      ledger.row(`${name}, ${label}`, () => {
        fs.rmSync(file, { force: true, recursive: true });
        change();
        assert.equal(read(), expected);
      });
    row("as stored", place(text), true);
    row("signed again", place(signed(payload)), true);
    row("missing", () => undefined, false);
    row("a folder", () => fs.mkdirSync(file), false);
    // Windows lets only a privileged account link a file.
    if (process.platform !== "win32")
      row(
        "a link",
        () => {
          const real = path.join(root, `real-${name}`);
          fs.writeFileSync(real, text);
          fs.symlinkSync(real, file);
        },
        false,
      );
    row(
      "over the limit",
      () => {
        fs.writeFileSync(file, text);
        fs.truncateSync(file, LIMIT + 1);
      },
      false,
    );
    row("one line", place(first), false);
    row("no header", place(`null\n${payload}`), false);
    row("a cut header", place(`{\n${payload}`), false);
    row(
      "another format",
      place(signed(payload, { format: `${header.format}0` })),
      false,
    );
    row("another digest", place(`${first}\n${payload} `), false);
    row("no entry", place(signed("null")), false);
    row(
      "another identity",
      place(signed(JSON.stringify({ ...entry, identity: "other" }))),
      false,
    );
    for (const [member, value] of [
      ["buildInfo", 1],
      ["lintState", 1],
      ["buildInfoDir", 1],
      ["buildInfoDir", "relative"],
    ] as const)
      if (member in entry)
        row(
          `${member} is ${JSON.stringify(value)}`,
          place(signed(JSON.stringify({ ...entry, [member]: value }))),
          false,
        );
    fs.rmSync(file, { force: true, recursive: true });
    fs.writeFileSync(file, text);
  }

  // 3. State that cannot be kept.
  const kept = () => documents.map((file) => fs.readFileSync(file, "utf8"));
  const before = kept();
  const blocked = path.join(root, "blocked");
  fs.writeFileSync(blocked, "a file");
  const large = path.join(root, "large");
  fs.writeFileSync(large, "");
  fs.truncateSync(large, LIMIT + 1);
  const writes: [name: string, attempt: () => boolean][] = [
    [
      "a missing build info",
      () => persist({ sourceBuildInfoFile: path.join(root, "missing") }),
    ],
    ["a folder as build info", () => persist({ sourceBuildInfoFile: from })],
    ["a large build info", () => persist({ sourceBuildInfoFile: large })],
    ["a store below a file", () => persist({ directory: blocked })],
    ["a store that may not change", () => persist({ canChange: () => false })],
    ...(
      [
        ["an empty session", {}, undefined],
        ["a session below a file", { directory: blocked }, "linted"],
      ] as const
    ).map(([name, changes, state]): [string, () => boolean] => [
      name,
      () => {
        const session = open({ ...changes, key: "written" });
        if (state !== undefined)
          fs.writeFileSync(path.join(session.dir, "lint-state.json"), state);
        try {
          return session.persist();
        } finally {
          session.cleanup();
        }
      },
    ]),
  ];
  for (const [name, attempt] of writes)
    ledger.row(name, () => {
      assert.equal(attempt(), false);
      assert.deepEqual(kept(), before);
      assert.equal(fs.readdirSync(store.directory).length, documents.length);
      assert.equal(fs.readFileSync(blocked, "utf8"), "a file");
    });

  // 4. Nowhere to work, and nothing to start from.
  ledger.row("a session in a missing folder", () =>
    assert.equal(
      RuntimeIncrementalState.prepareCheckSession({
        ...store,
        projectRoot: root,
        runDir: path.join(root, "missing"),
      }),
      undefined,
    ),
  );
  ledger.row("a seed from nowhere", () => {
    const targetEmitDir = folder("emit");
    assert.equal(
      RuntimeIncrementalState.seedEmitDir({
        relocatedEmittedSources: {},
        sourceEmitDir: from,
        targetEmitDir,
      }),
      undefined,
    );
    assert.deepEqual(fs.readdirSync(targetEmitDir), []);
  });
  ledger.row("build info that is no record", () => {
    for (const text of ["null", "[]", "1", "{"])
      assert.equal(
        RuntimeIncrementalState.relocateBuildInfo(text, from, to),
        text,
      );
  });
  ledger.throwIfFailed("check state was believed or kept wrongly");
}
