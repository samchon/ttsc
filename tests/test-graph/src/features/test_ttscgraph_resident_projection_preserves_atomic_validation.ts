import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { TtscGraphMemory } from "../../../../packages/graph/src/model/TtscGraphMemory";
import { TtscGraphShardStore } from "../../../../packages/graph/src/model/TtscGraphShardStore";
import type { ITtscGraphSnapshot } from "../../../../packages/graph/src/structures/ITtscGraphSnapshot";
import { compactTransaction } from "./internal/compactTransaction";
import type { CompleteTransaction } from "./internal/sessionTransactions";

/**
 * Verifies projection failure and invalid transactions cannot publish partial
 * generations.
 *
 * The store must commit only after the model callback succeeds, keeping
 * validation identical for immutable and mutable consumers.
 *
 * 1. Start from one valid committed population of a configuration, a metadata and
 *    a source shard, break each rule a delta must keep, and compare the
 *    reason.
 * 2. Contradict a shard the delta does not touch: own its node, source or config,
 *    or drop a node its edge still names (samchon/ttsc#2217).
 * 3. Throw an original cancellation or projection error after validation.
 * 4. Apply a valid successor of the same base after each refusal and require the
 *    old model and base coordinates to remain intact.
 * 5. Leave out the manifest and the universe, and require the generation to refuse
 *    a missing shard and a universe the store does not hold
 *    (samchon/ttsc#2667). Follow compact and complete transactions with each
 *    other, and refuse the name of one form on the other (samchon/ttsc#2694).
 * 6. Refuse a first transaction that is not complete, and read the order of the
 *    rows and the bytes of a digest from written-out answers.
 * 7. Change the caller's universe after its commit, then remove a config with its
 *    universe entry and bring it back (samchon/ttsc#2816).
 *
 * @evidence contracts/testing.md#behavioral-verification Actual store rejects digest, manifest, base, source/edge/config/duplicate ownership failures and callback refusals, then accepts the valid successor without partial state.
 * @evidence contracts/testing.md#independent-expectations Authored malformed fields and original thrown object identities define rejection; literal old/new signatures and successful unchanged-base successor prove atomicity.
 * @evidence contracts/testing.md#distinguishing-cases Each refusal breaks one rule while every rule checked before it holds, and its literal message tells it from its neighbours. Contents are broken under agreeing digests, so only the content rule can refuse them. An owner, an input or a remaining edge in an untouched shard and callback cancellation/refusal are rows of their own.
 * @evidence contracts/testing.md#execution-ownership The matching source-unit export calls actual shard validation and model projection with explicitly authored protocol inputs in-process; no worker, compiler, native host, install or build runs. Computed fixture hashes qualify inputs; one digest is compared with the hash of written-out Go text.
 */

export function test_ttscgraph_resident_projection_preserves_atomic_validation(): void {
  const failures: unknown[] = [];
  const left = shard("src/left.ts", "Left"),
    leftId = left.nodes[0]!.id,
    changed = structuredClone(left);
  changed.nodes[0]!.signature = "(): number";
  const initial = configured(transaction([config(), metadata(), left], 1)),
    valid = configured(
      transaction([config(), metadata(), changed], 2, initial),
    );

  const refuse = (
    message: string | RegExp,
    corrupt: (delta: Delta) => void,
    seal: boolean,
  ): void => {
    try {
      const store = new TtscGraphShardStore(),
        first = project(store, initial),
        tx = structuredClone(valid);
      const [config, metadata, source] = tx.upserts.map(({ shard }) => shard);
      corrupt({ tx, config: config!, metadata: metadata!, source: source! });
      assert.throws(() => project(store, seal ? sealed(tx, initial) : tx), {
        message:
          typeof message === "string" ? `@ttsc/graph: ${message}` : message,
      });
      assert.equal(first.node(leftId)!.signature, "(): void");
      assert.equal(
        project(store, valid, first).node(leftId)!.signature,
        "(): number",
      );
    } catch (error) {
      failures.push(new Error(String(message), { cause: error }));
    }
  };

  // Coordinates, membership and identity: the transaction as it was sent.
  for (const [message, corrupt] of [
    [
      "ttscgraph sends graph snapshot protocol v2, this client reads v1",
      ({ tx }) => (tx.protocolVersion = 2),
    ],
    [
      "ttscgraph sends dump schema v9, this client reads v8",
      ({ tx }) => (tx.schemaVersion = 9),
    ],
    ["native transaction sequence is invalid", ({ tx }) => (tx.sequence = 0)],
    ["native transaction sequence is invalid", ({ tx }) => (tx.sequence = 1.5)],
    [
      "native transaction generation is empty",
      ({ tx }) => (tx.generation = ""),
    ],
    [/has stale base 1\/[0-9a-f]{64}$/u, ({ tx }) => (tx.sequence = 3)],
    [/has stale base 99\/[0-9a-f]{64}$/u, ({ tx }) => (tx.baseSequence = 99)],
    [/has stale base 1\/other$/u, ({ tx }) => (tx.baseGeneration = "other")],
    [
      "native transaction changed its resident project coordinates",
      ({ tx }) => (tx.project = "/other"),
    ],
    [
      "native transaction changed its resident project coordinates",
      ({ tx }) => (tx.tsconfig = "tsconfig.other.json"),
    ],
    [
      "native transaction deletes unknown shard src/none.ts",
      ({ tx }) => tx.deletes.push("src/none.ts"),
    ],
    [
      "native transaction repeats shard src/left.ts",
      ({ tx }) => tx.deletes.push("src/left.ts", "src/left.ts"),
    ],
    [
      "native transaction touches shard src/left.ts more than once",
      ({ tx }) => tx.deletes.push("src/left.ts"),
    ],
    [
      "native transaction touches shard src/left.ts more than once",
      ({ tx }) => tx.upserts.push(tx.upserts[2]!),
    ],
    ["native shard key is invalid: ", ({ tx }) => tx.deletes.push("")],
    [
      "native shard key is invalid: a\0b",
      ({ source }) => (source.key = "a\0b"),
    ],
    [
      /native shard src\/left\.ts digest f{64} does not match [0-9a-f]{64}$/u,
      ({ tx }) => (tx.upserts[2]!.digest = "f".repeat(64)),
    ],
    [
      "native shard manifest must be strictly key-sorted",
      ({ tx }) => tx.manifest.splice(1, 0, tx.manifest[0]!),
    ],
    [
      "native shard manifest does not describe the reconstructed generation",
      ({ tx }) => tx.manifest.pop(),
    ],
    [
      "native shard manifest disagrees at src/left.ts",
      ({ tx }) => (tx.manifest[2]!.digest = "f".repeat(64)),
    ],
    [
      "native shard manifest disagrees at src/other.ts",
      ({ tx }) => (tx.manifest[2]!.key = "src/other.ts"),
    ],
    [
      /native generation f{64} does not match [0-9a-f]{64}$/u,
      ({ tx }) => (tx.generation = "f".repeat(64)),
    ],
    // Without a sent manifest the generation alone proves what the store holds:
    // a shard that did not arrive, and a universe it was not told of.
    [
      /native generation [0-9a-f]{64} does not match [0-9a-f]{64}$/u,
      ({ tx }) => {
        Object.assign(tx, compactTransaction(tx, true));
        tx.upserts.pop();
      },
    ],
    [
      /native generation [0-9a-f]{64} does not match [0-9a-f]{64}$/u,
      ({ tx }) => {
        tx.universe.roots.push({ config: "tsconfig.json", file: "a.ts" });
        Object.assign(tx, compactTransaction(tx, true));
      },
    ],
    // A config moves under the universe that was left out.
    [
      "native config shard disagrees with universe input tsconfig.json",
      ({ tx, config }) => {
        config.config!.digest = "2".repeat(64);
        Object.assign(tx, compactTransaction(sealed(tx, initial), true));
      },
    ],
    // Each form has its own name.
    [
      /native generation [0-9a-f]{64} does not match [0-9a-f]{64}$/u,
      ({ tx }) => Object.assign(tx, { manifest: undefined }),
    ],
    [
      /native generation [0-9a-f]{64} does not match [0-9a-f]{64}$/u,
      ({ tx }) => (tx.generation = compactTransaction(tx).generation),
    ],
  ] satisfies Refusal[])
    refuse(message, corrupt, false);

  // Contents: every digest, the manifest and the generation agree with them.
  const foreign = {
    file: "foreign.ts",
    line: 1,
    column: 1,
    code: 1,
    category: "error",
    message: "",
  } as const;
  for (const [message, corrupt] of [
    [
      "native config tsconfig.json has more than one shard",
      ({ tx, config }) =>
        tx.upserts.push({ digest: "", shard: { ...config, key: "0:again" } }),
    ],
    [
      "native source src/left.ts has more than one shard",
      ({ tx, source }) =>
        tx.upserts.push({
          digest: "",
          shard: { ...source, key: "src/again.ts", nodes: [] },
        }),
    ],
    [
      "native config shard disagrees with universe input tsconfig.json",
      ({ tx }) => (tx.universe.configs[0]!.digest = "2".repeat(64)),
    ],
    // The universe moves alone, and the config shard stays where it is.
    [
      "native config shard disagrees with universe input tsconfig.json",
      ({ tx }) => {
        tx.upserts.shift();
        tx.universe.configs[0]!.digest = "2".repeat(64);
      },
    ],
    [
      "native config shard disagrees with universe input other.json",
      ({ tx }) => tx.universe.configs.push({ file: "other.json", digest: "" }),
    ],
    [
      "native config shards do not cover the build universe",
      ({ tx }) => tx.universe.configs.pop(),
    ],
    [
      "native shard 0:config claims both source and config input",
      ({ config }) =>
        (config.source = { file: "a.ts", checkerDigest: "", diskDigest: "" }),
    ],
    [
      "native config shard 0:config unexpectedly owns facts",
      ({ config, metadata }) => config.nodes.push(metadata.nodes.pop()!),
    ],
    [
      "native config shard 0:config unexpectedly owns facts",
      ({ config }) =>
        config.edges.push({ from: leftId, to: leftId, kind: "calls" }),
    ],
    [
      "native config shard 0:config owns diagnostic from foreign.ts",
      ({ config }) => config.diagnostics.push(foreign),
    ],
    [
      `native source shard src/left.ts owns node ${leftId} from foreign.ts`,
      ({ source }) => (source.nodes[0]!.file = "foreign.ts"),
    ],
    [
      `native source shard src/left.ts owns node ${leftId} from src/left.ts`,
      ({ source }) => (source.nodes[0]!.external = true),
    ],
    [
      "native source shard src/left.ts owns diagnostic from foreign.ts",
      ({ source }) => source.diagnostics.push(foreign),
    ],
    [
      "native non-source shard 1:metadata unexpectedly owns edges",
      ({ metadata }) =>
        metadata.edges.push({ from: LEAF, to: leftId, kind: "calls" }),
    ],
    [
      `native metadata shard 1:metadata owns authored node ${LEAF}`,
      ({ metadata }) => (metadata.nodes[0]!.external = false),
    ],
    [
      "native metadata shard 1:metadata owns diagnostic from foreign.ts",
      ({ metadata }) => metadata.diagnostics.push(foreign),
    ],
    [
      `native node ${leftId} is owned by both src/left.ts and src/left.ts`,
      ({ source }) => source.nodes.push({ ...source.nodes[0]! }),
    ],
    [
      `native shard src/left.ts does not own edge source ${LEAF}`,
      ({ source }) =>
        source.edges.push({ from: LEAF, to: leftId, kind: "calls" }),
    ],
    [
      "native edge target is absent from the generation: absent",
      ({ source }) =>
        source.edges.push({ from: leftId, to: "absent", kind: "calls" }),
    ],
  ] satisfies Refusal[])
    refuse(message, corrupt, true);

  // The first transaction must be complete, and a refused one starts nothing.
  for (const partial of [
    { sequence: 2 },
    { baseSequence: 0 },
    { baseGeneration: initial.generation },
    { deletes: ["src/left.ts"] },
  ]) {
    const store = new TtscGraphShardStore();
    assert.throws(() => project(store, { ...initial, ...partial }), {
      message:
        "@ttsc/graph: initial native transaction is not a complete generation",
    });
    assert.ok(project(store, initial).node(leftId));
  }
  const rootless = new TtscGraphShardStore();
  assert.throws(() => project(rootless, { ...initial, universe: undefined }), {
    message:
      "@ttsc/graph: initial native transaction carries no build universe",
  });
  // A compact first transaction, one with a manifest that moves the universe,
  // and two compact ones that leave the moved universe out.
  const spared = compactTransaction(initial);
  assert.ok(project(rootless, spared).node(leftId));
  const rooted = configured(
    transaction([config(), metadata(), changed], 2, spared, [changed]),
  );
  const { universe } = rooted;
  universe.roots.push({ config: "tsconfig.json", file: "src/left.ts" });
  rooted.generation = generation(rooted);
  assert.ok(project(rootless, rooted).node(leftId));
  const emptied = compactTransaction(
    {
      ...transaction([config(), metadata()], 3, rooted, [], ["src/left.ts"]),
      universe,
    },
    true,
  );
  assert.equal(project(rootless, emptied).node(leftId), undefined);
  const refilled = compactTransaction(
    {
      ...transaction([config(), metadata(), left], 4, emptied, [left]),
      universe,
    },
    true,
  );
  assert.equal(project(rootless, refilled).node(leftId)!.signature, "(): void");
  ordersEveryRow();

  // A dump keeps its universe whatever the caller does to it. A config that
  // left with its universe entry can come back.
  const departing = new TtscGraphShardStore();
  const owned = configured(transaction([config(), metadata(), left], 1));
  const held = departing.applyProjection(owned, (dump) => dump);
  owned.universe.roots.push({ config: "tsconfig.json", file: "src/left.ts" });
  assert.deepEqual(held.provenance.universe.roots, []);
  const gone = transaction([metadata(), left], 2, owned, [], ["0:config"]);
  assert.ok(project(departing, gone).node(leftId));
  const returned = configured(
    transaction([config(), metadata(), left], 3, gone, [config()]),
  );
  assert.ok(project(departing, returned).node(leftId));

  // A contradiction between a touched shard and one the delta leaves alone.
  const caller = shard("src/caller.ts", "Caller"),
    callee = shard("src/callee.ts", "Callee"),
    moved = structuredClone(callee),
    broken = structuredClone(caller),
    added = shard("src/added.ts", "Added"),
    settings = config(),
    again = { ...config(), key: "0:again" },
    twin = { ...shard(callee.key, "Twin"), key: "src/twin.ts" };
  caller.edges.push({
    from: caller.nodes[0]!.id,
    to: callee.nodes[0]!.id,
    kind: "calls",
  });
  moved.nodes[0]!.id = "src/callee.ts#Moved:function";
  broken.edges.push({
    from: broken.nodes[0]!.id,
    to: "src/gone.ts#Gone:function",
    kind: "calls",
  });
  added.nodes[0]!.id = callee.nodes[0]!.id;
  const contradictions: [string, Shard[], Shard[], string[], RegExp][] = [
    [
      "owner in a retained shard",
      [caller, callee, added],
      [added],
      [],
      /Callee:function is owned by both src\/callee\.ts and src\/added\.ts/u,
    ],
    [
      "target no shard owns",
      [broken, callee],
      [broken],
      [],
      /target is absent from the generation: src\/gone\.ts#Gone/u,
    ],
    [
      "retained edge to a replaced node",
      [caller, moved],
      [moved],
      [],
      /target is absent from the generation: src\/callee\.ts#Callee/u,
    ],
    [
      "retained edge to a deleted shard",
      [caller],
      [],
      [callee.key],
      /target is absent from the generation: src\/callee\.ts#Callee/u,
    ],
    [
      "source of a retained shard",
      [caller, callee, twin],
      [twin],
      [],
      /native source src\/callee\.ts has more than one shard$/u,
    ],
    [
      "config of a retained shard",
      [again, caller, callee],
      [again],
      [],
      /native config tsconfig\.json has more than one shard$/u,
    ],
  ];
  for (const [name, population, changed, deletes, message] of contradictions) {
    try {
      const store = new TtscGraphShardStore(),
        initial = configured(transaction([settings, caller, callee], 1)),
        first = project(store, initial);
      assert.throws(
        () =>
          project(
            store,
            configured(
              transaction(
                [settings, ...population],
                2,
                initial,
                changed,
                deletes,
              ),
            ),
            first,
          ),
        { message },
      );
      // The refused delta left no owner or reference behind: the callee may go
      // once its caller lets go of it, and its node id may move elsewhere.
      const released = structuredClone(caller);
      released.edges = [];
      const valid = configured(
        transaction(
          [settings, released, added],
          2,
          initial,
          [released, added],
          [callee.key],
        ),
      );
      const second = project(store, valid, first);
      assert.equal(second.node(added.nodes[0]!.id)!.name, "Added");
      assert.equal(second.incoming(added.nodes[0]!.id).length, 1);
      // Its source, and the config of a shard that goes, are free again too.
      const third = project(
        store,
        configured(
          transaction(
            [again, released, added, twin],
            3,
            valid,
            [again, twin],
            [settings.key],
          ),
        ),
        second,
      );
      assert.equal(third.node(twin.nodes[0]!.id)!.name, "Twin");
    } catch (error) {
      failures.push(new Error(name, { cause: error }));
    }
  }
  for (const name of ["projection refusal", "cancellation"]) {
    try {
      // Every index moves with this delta, so one that moved before the
      // callback refuses the second attempt.
      const store = new TtscGraphShardStore(),
        initial = compactTransaction(transaction([caller, callee], 1)),
        first = project(store, initial),
        released = structuredClone(caller);
      released.edges = [];
      const valid = compactTransaction(
        transaction([released], 2, initial, [released], [callee.key]),
        true,
      );
      const error =
        name === "cancellation"
          ? new DOMException("authored cancellation", "AbortError")
          : new Error(name);
      assert.throws(
        () =>
          store.applyProjection(valid, () => {
            throw error;
          }),
        (actual) => actual === error,
      );
      assert.ok(first.node(callee.nodes[0]!.id));
      const second = store.applyProjection(valid, (dump, delta) => {
        assert.deepEqual(
          dump.nodes.map(({ id }) => id),
          [caller.nodes[0]!.id],
        );
        return TtscGraphMemory.fromResident(dump, first, delta);
      });
      assert.equal(second.node(callee.nodes[0]!.id), undefined);
      assert.equal(second.outgoing(caller.nodes[0]!.id).length, 0);
    } catch (error) {
      failures.push(new Error(name, { cause: error }));
    }
  }
  if (failures.length)
    throw new AggregateError(failures, "Atomic resident projection matrix");
}

type Shard = ITtscGraphSnapshot.IShard;

/** A valid delta over the base population, with the shards it upserts. */
interface Delta {
  tx: CompleteTransaction;
  config: Shard;
  metadata: Shard;
  source: Shard;
}

type Refusal = [message: string | RegExp, corrupt: (delta: Delta) => unknown];

/** The boundary leaf the metadata shard owns. */
const LEAF = "node_modules/dep/index.d.ts#Leaf:function";

function config(): Shard {
  return {
    key: "0:config",
    config: { file: "tsconfig.json", digest: "1".repeat(64) },
    nodes: [],
    edges: [],
    diagnostics: [],
  };
}

function metadata(): Shard {
  return {
    key: "1:metadata",
    nodes: [
      {
        id: LEAF,
        name: "Leaf",
        kind: "function",
        file: "node_modules/dep/index.d.ts",
        external: true,
      },
    ],
    edges: [],
    diagnostics: [],
  };
}

/** Name the configuration the config shard witnesses. */
function configured(tx: CompleteTransaction): CompleteTransaction {
  tx.universe.configs.push({ file: "tsconfig.json", digest: "1".repeat(64) });
  tx.generation = generation(tx);
  return tx;
}

/** Give a delta the digests, manifest and generation of its contents. */
function sealed(
  tx: CompleteTransaction,
  base: CompleteTransaction,
): CompleteTransaction {
  const digests = new Map(base.manifest.map((row) => [row.key, row.digest]));
  for (const key of tx.deletes) digests.delete(key);
  for (const upsert of tx.upserts) {
    upsert.digest = TtscGraphShardStore.shardDigest(upsert.shard);
    digests.set(upsert.shard.key, upsert.digest);
  }
  tx.manifest = [...digests]
    .map(([key, digest]) => ({ key, digest }))
    .sort((a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)));
  tx.generation = generation(tx);
  return tx;
}

/** What a dump promises its reader about order, and a digest about bytes. */
function ordersEveryRow(): void {
  const source = shard("src/left.ts", "Left");
  const [left, other] = [source.nodes[0]!.id, "src/left.ts#A:function"];
  source.nodes.push({ ...source.nodes[0]!, id: other, name: "A" });
  source.edges = [
    { from: left, to: other, kind: "calls" },
    { from: other, to: left, kind: "type_ref" },
    { from: other, to: left, kind: "calls" },
    { from: other, to: other, kind: "calls" },
  ];
  const finding = (file: string, line: number, column: number, code: number) =>
    ({ file, line, column, code, category: "error", message: "" }) as const;
  source.diagnostics = [
    finding("src/left.ts", 2, 1, 1),
    finding("src/left.ts", 1, 5, 2),
    finding("src/left.ts", 1, 2, 9),
    finding("src/left.ts", 1, 2, 3),
  ];
  const [settings, rest] = [config(), metadata()];
  settings.diagnostics = [finding("tsconfig.json", 1, 1, 1)];
  rest.diagnostics = [finding("", 1, 1, 1)];
  const dump = new TtscGraphShardStore().apply(
    configured(transaction([settings, rest, source], 1)),
  );
  assert.deepEqual(
    dump.nodes.map(({ id }) => id),
    [LEAF, other, left],
  );
  assert.deepEqual(
    dump.edges.map(({ from, to, kind }) => [from, to, kind]),
    [
      [other, other, "calls"],
      [other, left, "calls"],
      [other, left, "type_ref"],
      [left, other, "calls"],
    ],
  );
  assert.deepEqual(
    dump.diagnostics.map(({ file, line, column, code }) =>
      [file, line, column, code].join(":"),
    ),
    [
      ":1:1:1",
      "src/left.ts:1:2:3",
      "src/left.ts:1:2:9",
      "src/left.ts:1:5:2",
      "src/left.ts:2:1:1",
      "tsconfig.json:1:1:1",
    ],
  );

  // Go escapes what could end a script or a line, and leaves other text alone.
  assert.equal(
    TtscGraphShardStore.shardDigest({
      key: "<a> & \u2028\u2029생",
      nodes: [],
      edges: [],
      diagnostics: [],
    }),
    createHash("sha256")
      .update(
        '{"key":"\\u003ca\\u003e \\u0026 \\u2028\\u2029생","nodes":[],"edges":[],"diagnostics":[]}',
      )
      .digest("hex"),
  );
}

function transaction(
  shards: Shard[],
  sequence: number,
  previous?: ITtscGraphSnapshot.ITransaction,
  changed = shards,
  deletes: string[] = [],
): CompleteTransaction {
  const manifest = shards
    .map((shard) => ({
      key: shard.key,
      digest: TtscGraphShardStore.shardDigest(shard),
    }))
    .sort((a, b) => Buffer.compare(Buffer.from(a.key), Buffer.from(b.key)));
  const fields = {
    tsconfig: "tsconfig.json",
    producer: {
      tool: "authored-consumer-contract",
      version: "1",
      typescript: "no compiler",
    },
    capabilities: ["sourceDigests", "diskDigests", "docTags"],
    universe: { configs: [], roots: [] },
    manifest,
  };
  return {
    protocolVersion: 1,
    schemaVersion: 8,
    project: "/fixture",
    ...fields,
    sequence,
    generation: generation(fields),
    upserts: changed.map((shard) => ({
      shard,
      digest: TtscGraphShardStore.shardDigest(shard),
    })),
    deletes,
    ...(previous === undefined
      ? {}
      : {
          baseSequence: previous.sequence,
          baseGeneration: previous.generation,
        }),
  };
}
function generation(
  value: Pick<
    ITtscGraphSnapshot.ITransaction,
    "tsconfig" | "producer" | "capabilities" | "universe" | "manifest"
  >,
): string {
  return createHash("sha256")
    .update(
      JSON.stringify({
        tsconfig: value.tsconfig,
        producer: value.producer,
        capabilities: value.capabilities,
        universe: value.universe,
        manifest: value.manifest,
      }),
    )
    .digest("hex");
}
function shard(file: string, name: string): Shard {
  return {
    key: file,
    source: { file, checkerDigest: "0".repeat(64), diskDigest: "0".repeat(64) },
    nodes: [
      {
        id: file + "#" + name + ":function",
        name,
        kind: "function",
        file,
        external: false,
        signature: "(): void",
        docTags: [{ name: "evidence", text: "docs/spec.md#" + name }],
      },
    ],
    edges: [],
    diagnostics: [],
  };
}
function project(
  store: TtscGraphShardStore,
  input: ITtscGraphSnapshot.ITransaction,
  previous?: TtscGraphMemory,
): TtscGraphMemory {
  return store.applyProjection(input, (dump, delta) =>
    TtscGraphMemory.fromResident(dump, previous, delta),
  );
}
