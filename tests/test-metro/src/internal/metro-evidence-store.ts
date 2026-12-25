import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { TransformFactStore } from "../../../../packages/metro/src/core/TransformFactStore";
import { wrapCacheStores } from "../../../../packages/metro/src/core/cacheStores";
import { buildTransformEvidence } from "../../../../packages/metro/src/core/transformEvidence";
import {
  type TtscTransformFilesystemOperations,
  type TtscWatchInput,
  type TtscWatchInputState,
  captureWatchInputBaseline,
} from "../../../../packages/unplugin/src/api";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { nextFilesystemTick } from "../../../utils/src/internal/nextFilesystemTick";

interface MemoryStore {
  /** Encoded values by hexadecimal key. */
  entries: Map<string, string>;
  name: string;
  get(key: Buffer): unknown | Promise<unknown>;
  set(key: Buffer, value: unknown): void | Promise<void>;
  clear(): void;
}

const ENV_NAME = "TTSC_METRO_STORE_EVIDENCE_TEST";

function createMemoryStore(): MemoryStore {
  const entries = new Map<string, string>();
  return {
    entries,
    name: "memory",
    get(key) {
      const stored = entries.get(key.toString("hex"));
      return stored === undefined ? null : JSON.parse(stored);
    },
    set(key, value) {
      entries.set(key.toString("hex"), JSON.stringify(value));
    },
    clear() {
      entries.clear();
    },
  };
}

function observedInput(
  file: string,
  codec: "graph" | "host" = "host",
): TtscWatchInput {
  const baseline = captureWatchInputBaseline(file, undefined, {});
  assert.ok(baseline, `unstable baseline for ${file}`);
  const state: TtscWatchInputState =
    codec === "host"
      ? { codec, hash: baseline.hostHash }
      : {
          codec,
          hash: baseline.graphHash,
          realpath: baseline.realpath.path ?? null,
        };
  return {
    file,
    evidence: { identity: baseline.identity, missing: false, state },
  };
}

/** The evidence an entry holds in the raw store. */
async function storedEvidence(
  raw: MemoryStore,
  key: Buffer,
): Promise<{ facts: Record<string, number[]> }> {
  const entry = (await raw.get(key)) as {
    unstable_ttscMetroEvidence: { facts: Record<string, number[]> };
  };
  return entry.unstable_ttscMetroEvidence;
}

/**
 * Four modules share two inputs and own one each. Every fact lies once in the
 * raw store, and reads in flight observe each input once.
 */
async function assertSharedFacts(root: string): Promise<void> {
  const shared = ["lib.d.ts", "missing.d.ts"];
  const modules = ["m0", "m1", "m2", "m3"];
  const linked = path.join(root, "current", "linked.ts");
  // A stamp that is not from this moment lets metadata stand for content.
  const past = new Date(Date.now() - 60_000);
  fs.mkdirSync(path.join(root, "set-a"), { recursive: true });
  fs.mkdirSync(path.join(root, "set-b"));
  for (const name of ["lib.d.ts", "set-a/linked.ts", ...modules]) {
    fs.writeFileSync(path.join(root, name), `${name}\n`, "utf8");
    fs.utimesSync(path.join(root, name), past, past);
  }
  fs.linkSync(
    path.join(root, "set-a", "linked.ts"),
    path.join(root, "set-b", "linked.ts"),
  );
  nextFilesystemTick();
  fs.symlinkSync(
    path.join(root, "set-a"),
    path.join(root, "current"),
    "junction",
  );

  let reads: string[] = [];
  let looks = 0;
  const filesystem: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    lstat(file) {
      if (path.basename(file) === "lib.d.ts") ++looks;
      return DEFAULT_FILESYSTEM_OPERATIONS.lstat(file);
    },
    readFile(file) {
      reads.push(path.basename(file));
      return DEFAULT_FILESYSTEM_OPERATIONS.readFile(file);
    },
  };
  const wrap = (raw: MemoryStore): MemoryStore =>
    (wrapCacheStores([raw], root, undefined, filesystem) as MemoryStore[])[0]!;
  const result = (name: string) => ({
    payload: name,
    unstable_ttscMetroEvidence: buildTransformEvidence(
      [
        ...[...shared, name].map((input) =>
          observedInput(path.join(root, input)),
        ),
        observedInput(linked, "graph"),
      ],
      undefined,
    ),
  });
  const hits = async (store: MemoryStore) => {
    reads = [];
    const values = await Promise.all(
      modules.map((name) => store.get(Buffer.from(name))),
    );
    return {
      hits: modules.filter((_, index) => values[index] !== null),
      reads: reads.sort(),
    };
  };

  const raw = createMemoryStore();
  const store = wrap(raw);
  await Promise.all(
    modules.map((name) => store.set(Buffer.from(name), result(name))),
  );
  for (const input of [...shared, ...modules].map((name) =>
    path.join(root, name),
  ))
    assert.equal(
      [...raw.entries.values()].filter((text) =>
        text.includes(JSON.stringify(input)),
      ).length,
      1,
      `the store holds the fact of ${path.basename(input)} once`,
    );

  // The first round reads each input that exists once. Its witnesses then
  // answer for content, while the missing input is asked for again.
  assert.deepEqual(await hits(store), {
    hits: modules,
    reads: ["lib.d.ts", "linked.ts", ...modules, "missing.d.ts"],
  });
  looks = 0;
  assert.deepEqual(await hits(store), { hits: modules, reads: [] });
  const together = looks;
  looks = 0;
  assert.notEqual(await store.get(Buffer.from("m1")), null);
  assert.ok(looks > 0, "a hit still looks at its shared input");
  assert.equal(together, looks, "reads in flight share one look at an input");

  // A read in flight is answered with what the input holds after it began.
  const inFlight = store.get(Buffer.from("m0"));
  fs.writeFileSync(path.join(root, "m0"), "M0\n", "utf8");
  assert.equal(await inFlight, null);
  const edited = await hits(store);
  assert.deepEqual(edited.hits, ["m1", "m2", "m3"]);
  assert.deepEqual(
    edited.reads.filter((name) => name !== "m0"),
    [],
    "no unchanged input is read again",
  );

  fs.writeFileSync(path.join(root, "missing.d.ts"), "", "utf8");
  assert.deepEqual((await hits(store)).hits, [], "a missing input appeared");
  fs.rmSync(path.join(root, "missing.d.ts"));
  assert.deepEqual((await hits(store)).hits, ["m1", "m2", "m3"]);

  // The link moves to another directory that holds the same inode, so only the
  // input's location tells the two apart.
  const link = path.join(root, "current");
  const retarget = (target: string) => {
    fs.unlinkSync(link);
    fs.symlinkSync(path.join(root, target), link, "junction");
  };
  retarget("set-b");
  assert.deepEqual((await hits(store)).hits, [], "a parent link moved");
  retarget("set-a");
  assert.deepEqual((await hits(store)).hits, ["m1", "m2", "m3"]);

  // Another process finds the facts in the store, and a hit carries evidence
  // that Metro can write into an earlier store.
  const restarted = wrap(raw);
  assert.deepEqual((await hits(restarted)).hits, ["m1", "m2", "m3"]);
  const known = raw.entries.size;
  await restarted.set(
    Buffer.from("m1"),
    await restarted.get(Buffer.from("m1")),
  );
  assert.equal(raw.entries.size, known, "loaded facts are not stored again");
  const [permitted] = wrapCacheStores(
    [store],
    root,
    true,
    filesystem,
  ) as MemoryStore[];
  assert.notEqual(permitted, store);
  await permitted!.set(Buffer.from("m1"), result("m1"));
  assert.equal(raw.entries.size, known, "another wrap knows the same facts");
  const earlier = wrap(createMemoryStore());
  await earlier.set(Buffer.from("m1"), await restarted.get(Buffer.from("m1")));
  assert.deepEqual((await hits(earlier)).hits, ["m1"]);

  const [packKey, pack] = [...raw.entries].find(([, text]) =>
    text.includes(JSON.stringify(path.join(root, "lib.d.ts"))),
  )!;
  raw.entries.set(packKey, pack.replace("lib.d.ts", "LIB.d.ts"));
  assert.deepEqual((await hits(wrap(raw))).hits, [], "an altered pack misses");
  raw.entries.delete(packKey);
  const waiting = wrap(raw);
  assert.deepEqual((await hits(waiting)).hits, [], "a lost pack misses");
  raw.entries.set(packKey, pack);
  assert.deepEqual(
    (await hits(waiting)).hits,
    ["m1", "m2", "m3"],
    "a pack that appears later serves the same process",
  );
  raw.entries.delete(packKey);
  const refilled = wrap(raw);
  await refilled.set(Buffer.from("m2"), result("m2"));
  assert.deepEqual((await hits(wrap(raw))).hits, ["m2"]);

  // An entry without its facts must not exist, so their failed write fails it.
  let full = true;
  const failing = createMemoryStore();
  const { set } = failing;
  failing.set = (key, value) => {
    if (full) throw new Error("store is full");
    return set(key, value);
  };
  const recovering = wrap(failing);
  await assert.rejects(
    async () => await recovering.set(Buffer.from("m3"), result("m3")),
    /store is full/,
  );
  assert.equal(failing.entries.size, 0);
  full = false;
  await recovering.set(Buffer.from("m3"), result("m3"));
  assert.deepEqual((await hits(recovering)).hits, ["m3"]);
}

/** Evidence whose facts are told apart by their names alone. */
function evidence(...names: string[]) {
  return buildTransformEvidence(
    names.map((name) => ({
      file: path.resolve(name),
      evidence: {
        identity: name,
        missing: false,
        state: { codec: "host" as const, hash: name },
      },
    })),
    undefined,
  );
}

/**
 * Each edit of a module writes a result that shares one fact and brings one of
 * its own. A process that remembers two results releases the facts of earlier
 * edits, keeps the shared one, and reads old entries from the store.
 */
async function assertUnusedPacksAreReleased(): Promise<void> {
  const raw = createMemoryStore();
  let asked = 0;
  const stored: string[] = [];
  const watched: MemoryStore = {
    ...raw,
    get(key) {
      ++asked;
      return raw.get(key);
    },
    set(key, value) {
      stored.push(key.toString("hex"));
      return raw.set(key, value);
    },
  };
  const facts = new TransformFactStore(watched, () => 0, 2);
  await facts.write(evidence("shared"));
  const first = await facts.write(evidence("shared", "edit-0"));
  await facts.write(evidence("shared", "edit-1"));
  await facts.write(evidence("shared", "edit-0"));
  assert.equal(stored.length, 3, "a fact of the last two results is kept");
  await facts.write(evidence("shared", "edit-2"));
  await facts.write(evidence("shared", "edit-3"));
  assert.equal(stored.length, 5);
  await facts.write(evidence("shared", "edit-1"));
  assert.deepEqual(
    stored.slice(5),
    [stored[2]],
    "a fact no recent result used was released, and only that one",
  );

  assert.equal(asked, 0);
  for (let round = 0; round < 2; ++round)
    assert.deepEqual(await facts.read(first), evidence("shared", "edit-0"));
  assert.equal(asked, 1, "an old entry loads its released pack once");

  // Clearing the store during a load must not leave the pack known.
  const other = new TransformFactStore(raw);
  const reading = other.read(first);
  other.clear();
  raw.clear();
  await reading;
  assert.deepEqual(
    await new TransformFactStore(raw).read(
      await other.write(evidence("shared", "edit-0")),
    ),
    evidence("shared", "edit-0"),
  );
}

/**
 * A read loads a pack while a result writes an equal one and is then refused
 * for another pack, so nothing uses the written one. It must not hold back the
 * release of an older pack that a read used in between.
 */
async function assertWrittenPackTakesTheLatestPlace(): Promise<void> {
  const raw = createMemoryStore();
  const late = await new TransformFactStore(raw).write(evidence("late"));
  const older = await new TransformFactStore(raw).write(evidence("older"));
  const [lateKey] = Object.keys(late.facts);
  const [olderKey] = Object.keys(older.facts);

  let answer = (): void => undefined;
  let refuse = (): void => undefined;
  const asked: string[] = [];
  const stored: string[] = [];
  const facts = new TransformFactStore(
    {
      ...raw,
      get(key) {
        const name = key.toString("hex");
        asked.push(name);
        return name === lateKey
          ? new Promise((resolve) => {
              answer = () => resolve(raw.get(key));
            })
          : raw.get(key);
      },
      set(key, value) {
        const name = key.toString("hex");
        stored.push(name);
        return name === lateKey
          ? undefined
          : new Promise<void>((_resolve, reject) => {
              refuse = () => reject(new Error("store is full"));
            });
      },
    },
    () => 0,
    2,
  );
  /** Let everything run that waits for no answer of the store. */
  const settle = () => new Promise((resolve) => setImmediate(resolve));

  const loading = facts.read(late);
  assert.deepEqual(await facts.read(older), evidence("older"));
  const refused = [facts.write(evidence("refused"))];
  await settle();
  refused.push(facts.write(evidence("refused", "late")));
  const failures = Promise.allSettled(refused);
  refuse();
  assert.deepEqual(
    (await failures).map(({ status }) => status),
    ["rejected", "rejected"],
  );
  await settle();
  assert.equal(stored.at(-1), lateKey, "the equal pack was written");
  answer();
  assert.deepEqual(await loading, evidence("late"));

  // Two results that use neither pack make the older one too old.
  for (let result = 0; result < 2; ++result) await facts.write(evidence());
  assert.deepEqual(asked.splice(0), [lateKey, olderKey]);
  await facts.read(older);
  assert.deepEqual(asked, [olderKey], "the older pack was released");
}

/**
 * Another process can clear the store while this one still knows its packs. A
 * later result must not name a pack the store lost, and results written close
 * together share the question.
 */
async function assertLostPacksAreWrittenAgain(): Promise<void> {
  let clock = 0;
  let full = false;
  const asked: string[] = [];
  const raw = createMemoryStore();
  const watched: MemoryStore = {
    ...raw,
    get(key) {
      asked.push(key.toString("hex"));
      return raw.get(key);
    },
    set(key, value) {
      if (full) throw new Error("store is full");
      return raw.set(key, value);
    },
  };
  const facts = new TransformFactStore(watched, () => clock);
  /** What a process that starts now reads for a stored result. */
  const restarted = (stored: unknown) =>
    new TransformFactStore(raw).read(stored);

  const shared = evidence("shared");
  const [pack] = Object.keys((await facts.write(shared)).facts);
  clock = 999;
  await facts.write(shared);
  assert.deepEqual(asked, [], "a pack just written is not asked for");
  clock = 1_000;
  await Promise.all([facts.write(shared), facts.write(shared)]);
  assert.deepEqual(asked.splice(0), [pack], "writes together ask once");
  assert.equal(raw.entries.size, 1);

  const content = raw.entries.get(pack!)!;
  for (const damage of [
    () => raw.entries.clear(),
    () => void raw.entries.set(pack!, content.replaceAll("shared", "other")),
  ]) {
    damage();
    clock += 1_000;
    const own = evidence("shared", `own-${clock}`);
    assert.deepEqual(await restarted(await facts.write(own)), own);
    assert.equal(raw.entries.get(pack!), content);
  }

  // A refused repair fails its result, and the next one asks again at once.
  raw.entries.clear();
  clock += 1_000;
  full = true;
  await assert.rejects(facts.write(shared), /store is full/);
  full = false;
  assert.deepEqual(await restarted(await facts.write(shared)), shared);
}

/**
 * Verifies wrapped cache stores admit only current, well-formed per-result
 * evidence and skip persisting volatile results.
 *
 * 1. Store a result with valid host and environment evidence; verify hits, content
 *    edits and restorations, environment edits and restorations, empty
 *    evidence, and clear forwarding. Validate predicate-candidate appearance,
 *    graph evidence and plugin-tree evidence against current disk facts.
 * 2. Store malformed evidence, unsupported facts and volatile results; every read
 *    returns a miss without throwing. Exercise array, factory, omitted-default
 *    and already-wrapped store shapes.
 * 3. Store modules that share inputs. Count one stored copy, one content read and
 *    one metadata round of each input, then edit, relink, restart, and lose or
 *    refuse the stored facts. Remove or alter stored facts behind a running
 *    process, on a supplied clock. Its next result must be readable by a
 *    process that starts afterwards.
 * 4. Edit one module repeatedly in a process that remembers two results. Count the
 *    facts it stores and loads, and clear the store during a load. Write a pack
 *    that a read is loading, refuse the result that wrote it, and count whether
 *    an older pack is still released.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls production wrapCacheStores and buildTransformEvidence over real temporary files, verifying hits, misses after edits, hits after A-B-A restoration, candidate and tree invalidation, skipped volatile writes, clearing, all supported store shapes, and the number of stored facts and content reads.
 * @evidence contracts/testing.md#independent-expectations Each expected hit or miss follows from literal authored file/environment changes and protocol shapes, and each count from the authored list of distinct inputs, never from recomputing keys or evidence values.
 * @evidence contracts/testing.md#distinguishing-cases Separates current evidence, changed file content, restored content, changed and restored environment, unset versus empty environment, empty-input evidence, missing-candidate appearance and removal, graph and plugin-tree changes, volatile results, missing evidence, malformed versions and shapes, unsupported codecs, relative paths, store configurations, an edit during a read, a parent link moved to the same inode, a restarted process, a second store, and altered, lost or refused facts.
 * @evidence contracts/testing.md#execution-ownership One source unit owns its temporary root, in-memory stores and environment in-process, and removes the root in finally.
 */
export async function assertEvidenceCacheStoresFailClosed(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-store-evidence-"),
  );
  const environment: NodeJS.ProcessEnv = { [ENV_NAME]: "alpha" };
  /** Wrap `stores` in a config process that has this environment. */
  const wrapStores = (stores: unknown): unknown =>
    wrapCacheStores(stores, root, undefined, undefined, environment);
  try {
    const tracked = path.join(root, "tracked.txt");
    fs.writeFileSync(tracked, "one\n", "utf8");

    const raw = createMemoryStore();
    const wrapped = (wrapStores([raw]) as MemoryStore[])[0]!;
    assert.equal(wrapped.name, raw.name);
    const key = Buffer.from("valid-key");
    const valid = buildTransformEvidence(
      [observedInput(tracked)],
      { [ENV_NAME]: "alpha" },
      false,
    );
    await wrapped.set(key, {
      payload: 1,
      unstable_ttscMetroEvidence: valid,
    });
    assert.equal(((await wrapped.get(key)) as { payload: number }).payload, 1);

    fs.writeFileSync(tracked, "two\n", "utf8");
    assert.equal(await wrapped.get(key), null, "changed file content misses");
    fs.writeFileSync(tracked, "one\n", "utf8");
    assert.equal(
      ((await wrapped.get(key)) as { payload: number }).payload,
      1,
      "restoring the recorded content restores the hit",
    );

    environment[ENV_NAME] = "beta";
    assert.equal(await wrapped.get(key), null, "changed environment misses");
    delete environment[ENV_NAME];
    assert.equal(
      await wrapped.get(key),
      null,
      "an unset recorded environment differs from its previous value",
    );
    environment[ENV_NAME] = "alpha";
    assert.equal(
      ((await wrapped.get(key)) as { payload: number }).payload,
      1,
      "restoring the environment restores the hit",
    );

    const emptyKey = Buffer.from("empty-key");
    const emptyEvidence = buildTransformEvidence(undefined, undefined, false);
    await wrapped.set(emptyKey, {
      payload: 2,
      unstable_ttscMetroEvidence: emptyEvidence,
    });
    assert.equal(
      ((await wrapped.get(emptyKey)) as { payload: number }).payload,
      2,
      "empty evidence preserves passthrough module results",
    );

    const storedEmpty = await storedEvidence(raw, emptyKey);
    for (const [index, volatile] of [
      false,
      null,
      1,
      "true",
      {},
      [],
    ].entries()) {
      const markerKey = Buffer.from(`invalid-marker-${index}`);
      await wrapped.set(markerKey, {
        unstable_ttscMetroEvidence: { ...emptyEvidence, volatile },
      });
      assert.equal(
        await raw.get(markerKey),
        null,
        "invalid volatility must not persist",
      );
      await raw.set(markerKey, {
        unstable_ttscMetroEvidence: { ...storedEmpty, volatile },
      });
      assert.equal(
        await wrapped.get(markerKey),
        null,
        "invalid volatility must miss",
      );
    }

    const candidate = path.join(root, "resolve-candidate");
    const candidateBaseline = captureWatchInputBaseline(
      candidate,
      undefined,
      {},
    );
    assert.ok(candidateBaseline);
    const candidateKey = Buffer.from("candidate-key");
    await wrapped.set(candidateKey, {
      payload: 8,
      unstable_ttscMetroEvidence: {
        version: 1,
        inputs: [
          {
            file: candidate,
            evidence: {
              identity: candidateBaseline.identity,
              missing: true,
              state: {
                codec: "predicates",
                observation: {
                  directoryExists: candidateBaseline.directoryExists,
                  fileExists: candidateBaseline.fileExists,
                  realpath: candidateBaseline.realpath,
                  stat: candidateBaseline.stat,
                },
              },
            },
          },
        ],
        environment: {},
      },
    });
    assert.equal(
      ((await wrapped.get(candidateKey)) as { payload: number }).payload,
      8,
      "a missing resolution candidate validates while still absent",
    );
    fs.writeFileSync(candidate, "now exists\n", "utf8");
    assert.equal(
      await wrapped.get(candidateKey),
      null,
      "a file appearing at a higher-priority resolution candidate misses",
    );
    fs.rmSync(candidate);
    assert.equal(
      ((await wrapped.get(candidateKey)) as { payload: number }).payload,
      8,
      "removing the appeared candidate restores the previous hit",
    );

    const graphKey = Buffer.from("graph-key");
    const graphBaseline = captureWatchInputBaseline(tracked, undefined, {});
    assert.ok(graphBaseline);
    const graphEvidence = {
      version: 1 as const,
      inputs: [
        {
          file: tracked,
          evidence: {
            identity: graphBaseline.identity,
            missing: false,
            state: {
              codec: "graph" as const,
              hash: graphBaseline.graphHash,
              realpath: graphBaseline.realpath.ok
                ? graphBaseline.realpath.path
                : null,
            },
          },
        },
      ],
      environment: {},
    };
    await wrapped.set(graphKey, {
      payload: 9,
      unstable_ttscMetroEvidence: graphEvidence,
    });
    assert.equal(
      ((await wrapped.get(graphKey)) as { payload: number }).payload,
      9,
      "graph evidence validates against current file facts",
    );
    fs.writeFileSync(tracked, "graph changed\n", "utf8");
    assert.equal(await wrapped.get(graphKey), null);
    fs.writeFileSync(tracked, "one\n", "utf8");

    const treeRoot = path.join(root, "plugin-tree");
    fs.mkdirSync(treeRoot);
    fs.writeFileSync(path.join(treeRoot, "main.go"), "package main\n", "utf8");
    // The environment that keys a plugin build is supplied, so no Go runs.
    const treeFilesystem: TtscTransformFilesystemOperations = {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      buildEnvironments: {
        cachedAll: (directories) =>
          new Map([...directories].map((each) => [each, "environment"])),
        prepare: async () => "environment",
        read: () => "environment",
      },
    };
    const [treeStore] = wrapCacheStores(
      [createMemoryStore()],
      root,
      undefined,
      treeFilesystem,
    ) as MemoryStore[];
    assert.ok(treeStore);
    const treeBaseline = captureWatchInputBaseline(treeRoot, treeFilesystem, {
      projectRoot: root,
      tree: true,
    });
    assert.ok(treeBaseline);
    assert.ok(typeof treeBaseline.tree === "string");
    const treeKey = Buffer.from("tree-key");
    await treeStore.set(treeKey, {
      payload: 10,
      unstable_ttscMetroEvidence: {
        version: 1,
        inputs: [
          {
            file: treeRoot,
            evidence: {
              identity: treeBaseline.identity,
              missing: false,
              state: { codec: "tree", digest: treeBaseline.tree },
            },
          },
        ],
        environment: {},
      },
    });
    assert.equal(
      ((await treeStore.get(treeKey)) as { payload: number }).payload,
      10,
      "plugin-tree evidence validates while sources match",
    );
    fs.writeFileSync(path.join(treeRoot, "main.go"), "package other\n", "utf8");
    assert.equal(
      await treeStore.get(treeKey),
      null,
      "editing a plugin source tree invalidates its evidence",
    );
    fs.writeFileSync(path.join(treeRoot, "main.go"), "package main\n", "utf8");

    const unsetKey = Buffer.from("unset-key");
    const unsetEvidence = buildTransformEvidence(
      [],
      { [ENV_NAME]: null },
      false,
    );
    delete environment[ENV_NAME];
    await wrapped.set(unsetKey, {
      payload: 3,
      unstable_ttscMetroEvidence: unsetEvidence,
    });
    assert.equal(
      ((await wrapped.get(unsetKey)) as { payload: number }).payload,
      3,
      "recorded absence matches an unset variable",
    );
    environment[ENV_NAME] = "";
    assert.equal(
      await wrapped.get(unsetKey),
      null,
      "an empty value differs from a recorded absence",
    );
    environment[ENV_NAME] = "alpha";

    const volatileKey = Buffer.from("volatile-key");
    const volatileEvidence = buildTransformEvidence(
      [observedInput(tracked)],
      undefined,
      true,
    );
    await wrapped.set(volatileKey, {
      payload: 4,
      unstable_ttscMetroEvidence: volatileEvidence,
    });
    assert.equal(
      await raw.get(volatileKey),
      null,
      "volatile results are never written to the underlying store",
    );
    assert.equal(await wrapped.get(volatileKey), null);

    const rawKey = Buffer.from("raw-key");
    await raw.set(rawKey, { payload: 5 });
    assert.equal(
      await wrapped.get(rawKey),
      null,
      "results without evidence miss instead of throwing",
    );

    assert.notEqual(await wrapped.get(key), null, "the control still hits");
    const stored = await storedEvidence(raw, key);
    const [pack] = Object.keys(stored.facts);
    const malformed: unknown[] = [
      null,
      {},
      valid,
      { version: 2, facts: stored.facts },
      { ...stored, environment: [] },
      { ...stored, facts: "not-a-record" },
      { ...stored, facts: [[0]] },
      { ...stored, facts: { [pack!]: "0" } },
      { ...stored, facts: { [pack!]: [0, 1_000] } },
      { ...stored, facts: { ["0".repeat(64)]: [0] } },
      { ...stored, volatile: true },
    ];
    for (const [index, evidence] of malformed.entries()) {
      const malformedKey = Buffer.from(`malformed-${index}`);
      await raw.set(malformedKey, {
        payload: 6,
        unstable_ttscMetroEvidence: evidence,
      });
      assert.equal(
        await wrapped.get(malformedKey),
        null,
        `malformed evidence ${index} returns a miss`,
      );
    }

    const recorded = valid.inputs[0]!.evidence;
    const unusable: unknown[] = [
      null,
      { file: path.relative(root, tracked), evidence: recorded },
      { file: tracked },
      {
        file: tracked,
        evidence: {
          ...recorded,
          state: {
            codec: "membership",
            digest: "x",
            directories: [],
            policy: {},
          },
        },
      },
      {
        file: tracked,
        evidence: { ...recorded, state: { codec: "unknown", hash: "x" } },
      },
      {
        file: tracked,
        evidence: { ...recorded, workspace: { entries: [] } },
      },
    ];
    for (const [index, input] of unusable.entries()) {
      const unusableKey = Buffer.from(`unusable-${index}`);
      await wrapped.set(unusableKey, {
        payload: 6,
        unstable_ttscMetroEvidence: {
          version: 1,
          inputs: [valid.inputs[0], input],
          environment: {},
        },
      });
      assert.equal(
        await wrapped.get(unusableKey),
        null,
        `unusable fact ${index} returns a miss`,
      );
    }

    const left = raw.entries.get(key.toString("hex"))!;
    wrapped.clear();
    assert.equal(await wrapped.get(key), null, "clear forwards to the store");
    raw.entries.set(key.toString("hex"), left);
    assert.equal(await wrapped.get(key), null, "clear forgets loaded facts");
    await wrapped.set(key, { payload: 1, unstable_ttscMetroEvidence: valid });
    assert.notEqual(await wrapped.get(key), null, "facts are written again");

    // Another worker's result is stored as it came, and never served.
    const foreignKey = Buffer.from("foreign-key");
    for (const foreign of [
      { payload: 11 },
      { payload: 11, unstable_ttscMetroEvidence: null },
      { payload: 11, unstable_ttscMetroEvidence: "text" },
      "text",
      null,
    ]) {
      await wrapped.set(foreignKey, foreign);
      assert.deepEqual(await raw.get(foreignKey), foreign);
      assert.equal(await wrapped.get(foreignKey), null);
    }

    // Neither a name nor `clear` is invented, and `undefined` stays a miss.
    const [bare] = wrapCacheStores(
      [{ get: () => undefined, set: () => undefined }],
      root,
    ) as MemoryStore[];
    assert.equal("name" in bare!, false);
    assert.equal(bare!.clear(), undefined);
    assert.equal(await bare!.get(key), undefined);

    const functionRaw = createMemoryStore();
    const factory = wrapStores(() => [functionRaw]) as (
      metroCache: unknown,
    ) => MemoryStore[];
    const functionStores = factory({});
    assert.equal(functionStores.length, 1);
    assert.notEqual(functionStores[0], functionRaw);
    await functionStores[0]!.set(key, {
      payload: 7,
      unstable_ttscMetroEvidence: valid,
    });
    assert.equal(
      ((await functionStores[0]!.get(key)) as { payload: number }).payload,
      7,
      "factory cache stores are wrapped",
    );

    let fileStoreRoot: string | undefined;
    class FakeFileStore {
      readonly name = "file";
      constructor(options: { root: string }) {
        fileStoreRoot = options.root;
      }
      get() {
        return null;
      }
      set() {}
      clear() {}
    }
    const defaultFactory = wrapCacheStores(undefined, root) as (metro: {
      FileStore: typeof FakeFileStore;
    }) => MemoryStore[];
    const defaultStores = defaultFactory({ FileStore: FakeFileStore });
    assert.equal(defaultStores.length, 1);
    assert.equal(fileStoreRoot, path.join(os.tmpdir(), "metro-cache"));
    assert.equal(defaultStores[0]!.name, "file");
    assert.equal(defaultStores[0] instanceof FakeFileStore, false);

    // Shapes without a store to wrap pass through.
    const storeless = wrapCacheStores(undefined, root) as (
      metro: unknown,
    ) => unknown;
    for (const metro of [undefined, null, "metro", {}])
      assert.deepEqual(storeless(metro), []);
    const unusual = wrapCacheStores((metro: unknown) => metro, root) as (
      metro: unknown,
    ) => unknown;
    assert.equal(unusual("metro"), "metro", "a factory hears Metro's module");
    assert.equal(wrapCacheStores(null, root), null);

    const wrappedAgain = wrapCacheStores([wrapped], root) as MemoryStore[];
    assert.equal(
      wrappedAgain[0],
      wrapped,
      "wrapping an already wrapped store preserves the wrapper",
    );

    await assertSharedFacts(path.join(root, "shared"));
    await assertLostPacksAreWrittenAgain();
    await assertUnusedPacksAreReleased();
    await assertWrittenPackTakesTheLatestPlace();
  } finally {
    fs.rmSync(root, { force: true, recursive: true, maxRetries: 10 });
  }
}
