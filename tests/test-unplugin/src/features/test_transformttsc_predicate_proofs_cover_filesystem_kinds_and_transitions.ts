import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { createFilesystemPathIdentityContext } from "../../../../packages/ttsc/src/internal/pathIdentity/createFilesystemPathIdentityContext";
import type { TtscTransformFilesystemOperations } from "../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { validateGraphInputObservation } from "../../../../packages/unplugin/src/core/transform/inputs/validateGraphInputObservation";
import { collectExternalInputHashes } from "../../../../packages/unplugin/src/core/transform/project/collectExternalInputHashes";
import type { TtscWatchInputKeyBaseline } from "../../../../packages/unplugin/src/core/transform/watch/TtscWatchInputKeyBaseline";
import { captureWatchInputBaseline } from "../../../../packages/unplugin/src/core/transform/watch/captureWatchInputBaseline";
import { captureWatchInputFileBaseline } from "../../../../packages/unplugin/src/core/transform/watch/captureWatchInputFileBaseline";
import { isWatchInputKeyBaseline } from "../../../../packages/unplugin/src/core/transform/watch/isWatchInputKeyBaseline";
import { watchInputEvidenceMatchesBaseline } from "../../../../packages/unplugin/src/core/transform/watch/watchInputEvidenceMatchesBaseline";
import { TestFailureLedger } from "../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../utils/src/TestProject";

interface IFilesystemState {
  contents?: Buffer;
  kind: "directory" | "file" | "missing" | "other";
  lexical?: string;
  readable?: boolean;
  realpath?: string;
}

/** What the compiler observed at an input, and what a replay of it reports. */
type ReplayRow = [
  name: string,
  file: string,
  observation: Parameters<typeof validateGraphInputObservation>[1],
  filesystem: TtscTransformFilesystemOperations,
  reasons: string[],
];

/**
 * Verifies predicate proofs across every filesystem kind and transition.
 *
 * A watch input's recorded predicate decides whether a later change invalidates
 * its generation. A proof that answers for the wrong kind (a directory for a
 * file, a link for its target, a malformed baseline) either misses a change or
 * claims coverage it does not have.
 *
 * 1. Capture file baselines for missing, regular and non-regular candidates, build
 *    serialized-baseline variants that are malformed, and compare them with the
 *    predicates, host and graph evidence codecs.
 * 2. Assert every kind and transition matches only the predicates it satisfies,
 *    and malformed input fails closed.
 * 3. Replay TypeScript-Go's realpath fallback and accessible-entry listings under
 *    POSIX and Windows path semantics.
 * 4. Replay the same predicates over real folders, files and links.
 *
 * @evidence contracts/testing.md#behavioral-verification Baseline validators distinguish missing/file/directory/unreadable/link states, exact invalidation reasons and the lexical fallback.
 * @evidence contracts/testing.md#independent-expectations Literal reason arrays, independent SHA-256 fixture bytes and authored stat/realpath tables specify the predicate observations rather than generating expected validator output.
 * @evidence contracts/testing.md#distinguishing-cases Codec-strength and malformed-baseline negatives, kind/content/target transitions, BOM and Win32/POSIX path policies cover proof boundaries.
 * @evidence contracts/testing.md#execution-ownership One in-process unit whose rows all run after one fails. The last rows use actual temporary junction/directory links, and links to files where the system lets every user make them. No native build runs.
 */
export async function test_transformttsc_predicate_proofs_cover_filesystem_kinds_and_transitions(): Promise<void> {
  const ledger = new TestFailureLedger();
  assertFileBaselines(ledger);
  assertSerializedBaselines(ledger);
  assertReplays(ledger);
  assertPathSemantics(ledger);
  assertRealFilesystemKinds(ledger);
  ledger.throwIfFailed("a predicate answers for a state it did not see");
}

const root = path.resolve("predicate-proof-root");

/** A baseline of the one predicate that project discovery asks. */
function assertFileBaselines(ledger: TestFailureLedger): void {
  const missing = captureWatchInputFileBaseline(
    path.join(root, "missing", "tsconfig.json"),
    state({ kind: "missing" }),
  );
  assert.ok(missing);
  ledger.row("a missing candidate records one predicate", () => {
    assert.deepEqual(Object.keys(missing).sort(), ["fileExists", "identity"]);
    assert.equal(missing.fileExists, false);
    assert.equal(isWatchInputKeyBaseline(missing), true);
  });
  for (const [evidence, matches] of [
    [{ codec: "predicates", observation: { fileExists: false } }, true],
    [{ codec: "host", hash: "unavailable" }, false],
    [{ codec: "graph", hash: "unavailable", realpath: null }, false],
    [{ codec: "predicates", observation: { directoryExists: false } }, false],
    [{ codec: "predicates", observation: { readFile: { ok: false } } }, false],
    [{ codec: "predicates", observation: { realpath: { ok: false } } }, false],
    [{ codec: "predicates", observation: { stat: "missing" } }, false],
  ] as const)
    ledger.row(`one predicate against ${JSON.stringify(evidence)}`, () =>
      assert.equal(
        watchInputEvidenceMatchesBaseline(
          { identity: missing.identity, missing: true, state: evidence },
          missing,
        ),
        matches,
      ),
    );

  const candidate = path.join(root, "special", "tsconfig.json");
  const special = captureWatchInputFileBaseline(
    candidate,
    state({ kind: "other" }),
  );
  const regular = captureWatchInputFileBaseline(
    candidate,
    state({ kind: "file" }),
  );
  ledger.row("an entry that is no regular file", () => {
    assert.ok(special);
    assert.ok(regular);
    assert.equal(special.fileExists, false);
    assert.equal(regular.fileExists, true);
    assert.equal(
      watchInputEvidenceMatchesBaseline(
        {
          identity: regular.identity,
          missing: false,
          state: { codec: "predicates", observation: { fileExists: true } },
        },
        special,
      ),
      false,
      "a file in its place invalidates the baseline",
    );
  });
}

/** A baseline that comes back from a host's cache as plain data. */
function assertSerializedBaselines(ledger: TestFailureLedger): void {
  const candidate = path.join(root, "special", "tsconfig.json");
  const file = captureWatchInputFileBaseline(
    path.join(root, "missing", "tsconfig.json"),
    state({ kind: "missing" }),
  );
  const broad = captureWatchInputBaseline(
    candidate,
    state({ contents: Buffer.from("export {};\n"), kind: "file" }),
  );
  assert.ok(file);
  assert.ok(broad);
  ledger.row("a whole baseline", () =>
    assert.equal(isWatchInputKeyBaseline(broad), true),
  );
  for (const malformed of [
    { fileExists: false },
    { ...file, identity: false },
    { ...file, hostHash: broad.hostHash },
    { ...broad, fileExists: false },
    { ...broad, graphHash: "not-a-content-state" },
    { ...broad, realpath: { ok: false, path: candidate } },
    { ...broad, realpath: { ok: true } },
    { ...broad, tree: "not-a-digest" },
    ...[
      null,
      {},
      { directories: [] },
      { directories: [], files: "a.ts" },
      { directories: [], files: [""] },
      { directories: [], files: [1] },
      { directories: ["b", "a"], files: [] },
      { directories: [], files: [], other: [] },
    ].map((accessibleEntries) => ({ ...broad, accessibleEntries })),
  ])
    ledger.row(`malformed: ${JSON.stringify(malformed)}`, () => {
      assert.equal(isWatchInputKeyBaseline(malformed), false);
      assert.equal(
        watchInputEvidenceMatchesBaseline(
          {
            identity: broad.identity,
            missing: false,
            state: { codec: "graph", hash: broad.graphHash, realpath: null },
          },
          malformed as TtscWatchInputKeyBaseline,
        ),
        false,
        "it must never suppress an invalidation",
      );
    });

  // A listing agrees only with the same names in the same groups.
  const listed = {
    ...broad,
    accessibleEntries: { directories: ["lib"], files: ["a.ts", "b.ts"] },
  };
  ledger.row("a baseline with a listing", () =>
    assert.equal(isWatchInputKeyBaseline(listed), true),
  );
  for (const [directories, files, agrees] of [
    [["lib"], ["a.ts", "b.ts"], true],
    [["lib"], ["a.ts"], false],
    [["lib"], ["a.ts", "c.ts"], false],
    [["src"], ["a.ts", "b.ts"], false],
    [[], ["a.ts", "b.ts", "lib"], false],
  ] as [string[], string[], boolean][])
    for (const [name, baseline, expected] of [
      ["the listing", listed, agrees],
      ["a baseline without a listing", broad, false],
    ] as const)
      ledger.row(
        `${name} against ${files.join()} in ${directories.join()}`,
        () =>
          assert.equal(
            watchInputEvidenceMatchesBaseline(
              {
                identity: broad.identity,
                missing: false,
                state: {
                  codec: "predicates",
                  observation: { accessibleEntries: { directories, files } },
                },
              },
              baseline,
            ),
            expected,
          ),
      );
}

/** Each kind of input against the kind it had for the compiler. */
function assertReplays(ledger: TestFailureLedger): void {
  const directory = state({
    kind: "directory",
    realpath: path.join(root, "directory-target"),
  });
  const typeRoot = path.join(root, "node_modules", "@types");
  const typeRootFilesystem = {
    ...directory,
    readdir: () =>
      ["zeta", "alpha"].map(
        (name) =>
          ({
            isDirectory: () => true,
            isFile: () => false,
            name,
          }) as fs.Dirent,
      ),
  };
  const absent = { fileExists: false };
  const contents = Buffer.from("export const selected = true;\n");
  const selected = path.join(root, "selected.ts");
  const target = path.join(root, "store", "selected.ts");
  const selectedProof = {
    directoryExists: false,
    fileExists: true,
    readFile: { hash: sha256(contents), ok: true as const },
    realpath: { ok: true as const, path: target },
    stat: "file" as const,
  };
  const selectedAs = (change: Partial<IFilesystemState>) =>
    state({
      contents,
      kind: "file",
      lexical: selected,
      realpath: target,
      ...change,
    });
  const unreadableProof = {
    fileExists: true,
    readFile: { ok: false as const },
    realpath: { ok: true as const, path: selected },
  };
  for (const [name, file, observation, filesystem, reasons] of [
    [
      "a directory as it was",
      path.join(root, "punycode"),
      {
        directoryExists: true,
        fileExists: false,
        readFile: { ok: false },
        realpath: { ok: true, path: path.join(root, "directory-target") },
        stat: "directory",
      },
      directory,
      [],
    ],
    [
      "the listing of automatic type packages",
      typeRoot,
      { accessibleEntries: { directories: ["alpha", "zeta"], files: [] } },
      typeRootFilesystem,
      [],
    ],
    [
      "an added type package",
      typeRoot,
      { accessibleEntries: { directories: ["alpha"], files: [] } },
      typeRootFilesystem,
      ["accessible-entries-changed"],
    ],
    [
      "a listing of a directory that does not exist",
      typeRoot,
      {
        accessibleEntries: { directories: ["alpha"], files: [] },
        directoryExists: false,
      },
      typeRootFilesystem,
      ["proof-conflict"],
    ],
    [
      "a file that is still absent",
      path.join(root, "absent.ts"),
      absent,
      state({ kind: "missing" }),
      [],
    ],
    [
      "a directory where no file was",
      path.join(root, "directory.ts"),
      absent,
      directory,
      [],
    ],
    [
      "a file that appeared",
      path.join(root, "appeared.ts"),
      absent,
      state({ contents: Buffer.from("export {};\n"), kind: "file" }),
      ["file-exists-changed"],
    ],
    [
      "the lexical fallback of a failed realpath",
      path.join(root, "broken.ts"),
      {
        directoryExists: false,
        fileExists: false,
        readFile: { ok: false },
        realpath: { ok: true, path: path.join(root, "broken.ts") },
        stat: "missing",
      },
      state({ kind: "missing" }),
      [],
    ],
    ["a file as it was", selected, selectedProof, selectedAs({}), []],
    [
      "other content",
      selected,
      selectedProof,
      selectedAs({ contents: Buffer.from("export const selected = false;\n") }),
      ["read-file-changed"],
    ],
    [
      "another target",
      selected,
      selectedProof,
      selectedAs({ realpath: path.join(root, "other", "selected.ts") }),
      ["realpath-changed"],
    ],
    [
      "a directory in the place of a file",
      selected,
      selectedProof,
      selectedAs({
        contents: undefined,
        kind: "directory",
        realpath: path.join(root, "directory-target"),
      }),
      [
        "file-exists-changed",
        "directory-exists-changed",
        "stat-changed",
        "read-file-changed",
        "realpath-changed",
      ],
    ],
    [
      "a file that is still unreadable",
      selected,
      unreadableProof,
      selectedAs({ contents: undefined, readable: false, realpath: selected }),
      [],
    ],
    [
      "a file that became readable",
      selected,
      unreadableProof,
      selectedAs({ realpath: selected }),
      ["read-file-changed"],
    ],
    [
      "a byte order mark the compiler drops",
      selected,
      { readFile: { hash: sha256(contents), ok: true } },
      state({
        contents: Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), contents]),
        kind: "file",
        realpath: selected,
      }),
      [],
    ],
    [
      "a path that is both a directory and a file",
      selected,
      { directoryExists: true, fileExists: true },
      directory,
      ["proof-conflict"],
    ],
  ] as ReplayRow[])
    ledger.row(name, () =>
      assert.deepEqual(
        validateGraphInputObservation(file, observation, filesystem),
        reasons,
      ),
    );
}

/** The path rules of the observed system decide, whichever one runs this. */
function assertPathSemantics(ledger: TestFailureLedger): void {
  for (const [name, platform, file, answer, seen] of [
    [
      "equal names on Windows",
      "win32",
      "C:\\predicate-proof-root\\nested\\..\\selected.ts",
      "C:\\predicate-proof-store\\selected.ts",
      {
        kind: "file",
        lexical: "C:\\predicate-proof-root\\selected.ts",
        realpath: "C:\\predicate-proof-store\\selected.ts",
      },
    ],
    [
      "equal names on Linux",
      "linux",
      "/predicate-proof-root/a\\b/../selected.ts",
      "/predicate-proof-store/selected.ts",
      {
        kind: "file",
        lexical: "/predicate-proof-root/selected.ts",
        realpath: "/predicate-proof-store/selected.ts",
      },
    ],
    [
      "a normalized fallback on Windows",
      "win32",
      "C:\\predicate-proof-root\\nested\\..\\fallback.ts",
      "C:\\predicate-proof-root\\fallback.ts",
      { kind: "file" },
    ],
    [
      "a normalized fallback on Linux",
      "linux",
      "/predicate-proof-root/a\\b/../fallback.ts",
      "/predicate-proof-root/fallback.ts",
      { kind: "file" },
    ],
    [
      "the fallback of a missing file on Windows",
      "win32",
      "C:\\predicate-proof-root\\broken.ts",
      "C:\\predicate-proof-root\\broken.ts",
      { kind: "missing" },
    ],
  ] as [string, NodeJS.Platform, string, string, IFilesystemState][])
    ledger.row(name, () =>
      assert.deepEqual(
        validateGraphInputObservation(
          file,
          {
            realpath: { ok: true, path: answer },
            ...(seen.kind === "missing" ? { fileExists: false } : {}),
          },
          state(seen, platform),
        ),
        [],
      ),
    );
  ledger.row("a backslash in a POSIX name", () => {
    const posix = createFilesystemPathIdentityContext({
      caseSensitive: () => true,
      platform: "linux",
      realpath: (location) => path.posix.resolve(location),
    });
    assert.notEqual(
      posix.resolve("/repo/a\\b.ts").key,
      posix.resolve("/repo/a/b.ts").key,
      "it separates no folders, also on a Windows host",
    );
  });
}

/** Exercise the host implementation over real files, links, and broken links. */
function assertRealFilesystemKinds(ledger: TestFailureLedger): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-predicate-proof-"),
  );
  ledger.row("one entry per physical input, whatever state it is in", () => {
    const file = path.join(root, "external.txt");
    fs.writeFileSync(file, "one");
    const observe = () =>
      collectExternalInputHashes([
        file,
        [root, ".", "external.txt"].join(path.sep),
        path.join(root, "missing.txt"),
        root,
      ]);
    const before = Object.values(observe());
    assert.equal(before.length, 3, "two spellings of one file are one input");
    assert.equal(before[0], sha256(Buffer.from("one")));
    assert.equal(new Set(before).size, 3, "each state is its own");
    assert.deepEqual(Object.values(observe()), before);
    fs.writeFileSync(file, "two");
    fs.writeFileSync(path.join(root, "missing.txt"), "appeared");
    assert.deepEqual(Object.values(observe()), [
      sha256(Buffer.from("two")),
      sha256(Buffer.from("appeared")),
      before[2],
    ]);
  });

  const directory = path.join(root, "directory-target");
  const candidate = path.join(root, "candidate");
  fs.mkdirSync(directory);
  fs.symlinkSync(
    directory,
    candidate,
    process.platform === "win32" ? "junction" : "dir",
  );
  const directoryProof = {
    directoryExists: true,
    fileExists: false,
    readFile: { ok: false as const },
    realpath: { ok: true as const, path: directory },
    stat: "directory" as const,
  };
  ledger.row("a link to a directory is no file", () =>
    assert.deepEqual(
      validateGraphInputObservation(candidate, directoryProof),
      [],
    ),
  );
  fs.rmSync(candidate, { recursive: true });
  fs.writeFileSync(candidate, "export const selected = true;\n");
  ledger.row("a file in the place of the link", () =>
    assert.deepEqual(validateGraphInputObservation(candidate, directoryProof), [
      "file-exists-changed",
      "directory-exists-changed",
      "stat-changed",
      "read-file-changed",
      "realpath-changed",
    ]),
  );

  if (process.platform === "win32") return;
  const file = path.join(root, "file-target.ts");
  const contents = Buffer.from("export const linked = true;\n");
  fs.writeFileSync(file, contents);
  ledger.row("a link to a file has its content and its target", () => {
    const link = path.join(root, "file-link.ts");
    fs.symlinkSync(file, link, "file");
    assert.deepEqual(
      validateGraphInputObservation(link, {
        directoryExists: false,
        fileExists: true,
        readFile: { hash: sha256(contents), ok: true },
        realpath: { ok: true, path: file },
        stat: "file",
      }),
      [],
    );
  });
  ledger.row("a broken link is neither a file nor a directory", () => {
    const link = path.join(root, "broken.ts");
    fs.symlinkSync(path.join(root, "missing-target.ts"), link, "file");
    assert.deepEqual(
      validateGraphInputObservation(link, {
        directoryExists: false,
        fileExists: false,
        readFile: { ok: false },
        realpath: { ok: true, path: link },
        stat: "missing",
      }),
      [],
    );
  });
}

function state(
  value: IFilesystemState,
  platform: NodeJS.Platform = process.platform,
): TtscTransformFilesystemOperations {
  const pathApi = platform === "win32" ? path.win32 : path.posix;
  const missing = (): never => {
    const error = new Error("missing") as NodeJS.ErrnoException;
    error.code = "ENOENT";
    throw error;
  };
  const stats = {
    isDirectory: () => value.kind === "directory",
    isFile: () => value.kind === "file",
  };
  return {
    caseSensitive: () => true,
    exists: () => value.kind !== "missing",
    lstat: () => missing(),
    platform,
    readFile: () => {
      if (value.kind !== "file" || value.readable === false) return missing();
      return value.contents ?? Buffer.alloc(0);
    },
    readdir: () => [],
    realpath: (location) => {
      if (value.kind === "missing") return missing();
      if (
        value.realpath !== undefined &&
        (value.lexical === undefined ||
          pathApi.resolve(location) === pathApi.resolve(value.lexical))
      ) {
        return value.realpath;
      }
      return pathApi.resolve(location);
    },
    stat: () => (value.kind === "missing" ? missing() : (stats as never)),
    statBigInt: () => (value.kind === "missing" ? missing() : (stats as never)),
  };
}

function sha256(contents: Buffer): string {
  return crypto.createHash("sha256").update(contents).digest("hex");
}
