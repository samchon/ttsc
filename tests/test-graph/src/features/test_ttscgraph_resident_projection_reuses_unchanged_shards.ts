import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { TtscGraphMemory } from "../../../../packages/graph/src/model/TtscGraphMemory";
import { TtscGraphProjection } from "../../../../packages/graph/src/model/TtscGraphProjection";
import { TtscGraphShardStore } from "../../../../packages/graph/src/model/TtscGraphShardStore";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../../../../packages/graph/src/structures/ITtscGraphSnapshot";

/**
 * Verifies resident deltas retain unrelated immutable facts and index buckets.
 *
 * Only changed components may be rebuilt; retained snapshots and mutable public
 * dumps keep separate ownership.
 *
 * 1. Apply a multi-file population, then replace one source and one cross-file
 *    relation.
 * 2. Compare the complete projection and query indexes with full construction;
 *    inspect retained identities.
 * 3. Mutate public DTOs and caller inputs, then apply an empty delta without
 *    changing old models.
 * 4. Advance one model through edits, additions, deletions and metadata changes,
 *    and compare it after each step with a cold store that received only the
 *    result.
 * 5. Count the comparisons and map writes of a one-shard delta while the relations
 *    of the other 200 shards grow (samchon/ttsc#2217).
 * 6. Leave the manifest and a universe the store holds out of each delta, and count
 *    how often the projection serializes that universe (samchon/ttsc#2667).
 * 7.Project a large declaration population without expanding its relations into
 *    function arguments.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual applyProjection/fromResident retain unrelated node, structural edge and ordered symbol/name/citation/relation bucket identity while changed and shortened buckets update. Public apply returns detached mutable nested records, and a one-shard delta does the same work whatever the other shards relate.
 * @evidence contracts/testing.md#independent-expectations Literal old/new signatures, relations and counts define changes; a cold store that sorts and synthesizes the resulting shards at once defines complete projection equivalence. Identity assertions and operation counts distinguish unnecessary work without wall-clock thresholds.
 * @evidence contracts/testing.md#distinguishing-cases Many unrelated shards, incoming cross-edge change, changed shared-name bucket, empty delta, nested freeze, caller mutation, old-snapshot retention, a file whose facts come from two shards, an emptied and refilled source, a universe-only change, one and eight unrelated relations per declaration, and a large structural/relation/name-index population with exact independent membership assertions.
 * @evidence contracts/testing.md#execution-ownership The matching source-unit export calls actual shard validation and model projection with explicitly authored protocol inputs in-process; no worker, compiler, native host, install or build runs. Computed fixture hashes qualify inputs but do not independently prove digest encoding.
 */

export function test_ttscgraph_resident_projection_reuses_unchanged_shards(): void {
  const inputs = Array.from({ length: 20 }, (_, i) =>
    shard(
      "src/file" + String(i).padStart(2, "0") + ".ts",
      i === 0 ? "Left" : i === 1 ? "Right" : "Stable",
    ),
  );
  const left = inputs[0]!,
    right = inputs[1]!,
    stable = inputs[2]!;
  left.edges.push({
    from: left.nodes[0]!.id,
    to: right.nodes[0]!.id,
    kind: "calls",
  });
  const store = new TtscGraphShardStore(),
    fullStore = new TtscGraphShardStore();
  const initial = transaction(inputs, 1),
    first = project(store, initial),
    publicDump = fullStore.apply(initial);
  equivalent(first, TtscGraphMemory.from(publicDump));
  const oldStable = first.node(stable.nodes[0]!.id)!;
  assert.ok(Object.isFrozen(oldStable));
  assert.ok(Object.isFrozen(oldStable.docTags));
  assert.ok(Object.isFrozen(oldStable.docTags![0]));
  publicDump.nodes.find((x) => x.id === oldStable.id)!.name = "mutated DTO";
  publicDump.nodes.find((x) => x.id === oldStable.id)!.docTags![0]!.text =
    "mutated tag";
  const changed = structuredClone(left);
  changed.nodes[0]!.signature = "(): number";
  changed.nodes[0]!.name = "Stable";
  changed.edges = [];
  inputs[0] = changed;
  const delta = transaction(inputs, 2, initial, [changed]),
    second = project(store, delta, first),
    full = TtscGraphMemory.from(fullStore.apply(delta));
  equivalent(second, full);
  for (const input of inputs.slice(1)) {
    const id = input.nodes[0]!.id;
    assert.equal(second.node(id), first.node(id));
    assert.equal(
      second.named(input.nodes[0]!.name) === first.named(input.nodes[0]!.name),
      input.nodes[0]!.name !== "Stable",
    );
    assert.equal(
      second.symbols(input.nodes[0]!.name) ===
        first.symbols(input.nodes[0]!.name),
      input.nodes[0]!.name !== "Stable",
    );
    assert.equal(second.outgoing(input.key), first.outgoing(input.key));
  }
  assert.equal(
    second.citing("docs/spec.md#Stable"),
    first.citing("docs/spec.md#Stable"),
  );
  assert.notEqual(
    second.incoming(right.nodes[0]!.id),
    first.incoming(right.nodes[0]!.id),
  );
  assert.equal(
    second.incoming(right.nodes[0]!.id).filter((x) => x.kind === "calls")
      .length,
    0,
  );
  assert.equal(
    first.incoming(right.nodes[0]!.id).filter((x) => x.kind === "calls").length,
    1,
  );
  assert.equal(first.node(left.nodes[0]!.id)!.signature, "(): void");
  assert.equal(second.node(left.nodes[0]!.id)!.signature, "(): number");
  assert.equal(second.node(oldStable.id), oldStable);
  assert.equal(oldStable.docTags![0]!.text, "docs/spec.md#Stable");
  changed.nodes[0]!.signature = "caller overwrite";
  const noop = transaction(inputs, 3, delta, []);
  noop.manifest = delta.manifest;
  noop.generation = delta.generation;
  const third = project(store, noop, second);
  assert.ok(third.nodes.every((node, index) => node === second.nodes[index]));
  assert.ok(third.edges.every((edge, index) => edge === second.edges[index]));
  assert.equal(third.node(left.nodes[0]!.id)!.signature, "(): number");
  assert.notEqual(third.source, second.source);

  advancesLikeColdConstruction();
  const sparse = deltaWork(1);
  assert.deepEqual(deltaWork(8), sparse);
  assert.ok(sparse.comparisons < 50, JSON.stringify(sparse));
  readsOnlyForeignUniverses();

  // This is an input population, not a performance threshold. Structural
  // edges and shared query buckets must not become a function argument list.
  const count = 140_000;
  const large = shard("src/large.ts", "Large");
  large.nodes = Array.from({ length: count }, (_, index) => ({
    id: large.key + "#N" + String(index).padStart(6, "0") + ":function",
    name: "Large",
    kind: "function",
    file: large.key,
    external: false,
  }));
  const largeModel = project(
    new TtscGraphShardStore(),
    transaction([large], 1),
  );
  assert.equal(largeModel.nodes.length, count + 1);
  assert.equal(largeModel.edges.length, count);
  assert.equal(largeModel.named("Large").length, count);
  assert.equal(largeModel.symbols("Large").length, count);
  assert.equal(largeModel.outgoing(large.key).length, count);
  // One assertion for the whole population: an assertion per member costs more
  // than the projection itself.
  const named = largeModel.named("Large"),
    symbols = largeModel.symbols("Large");
  const misplaced = large.nodes.findIndex(({ id }, index) => {
    const node = largeModel.node(id),
      edge = largeModel.edges[index]!;
    return !(
      node?.name === "Large" &&
      named[index] === node &&
      symbols[index] === node &&
      edge.from === large.key &&
      edge.to === id &&
      edge.kind === "contains" &&
      Object.keys(edge).length === 3 &&
      largeModel.incoming(id)[0] === edge
    );
  });
  assert.equal(misplaced, -1, large.nodes[misplaced]?.id);
}

/** Each step's model must equal one a cold store builds from the same shards. */
function advancesLikeColdConstruction(): void {
  const population = new Map<string, Shard>();
  const store = new TtscGraphShardStore();
  const seen = new Map<string, TtscGraphMemory["nodes"][number]>();
  let model: TtscGraphMemory | undefined;
  let compared: TtscGraphMemory | undefined;
  let previous: ITtscGraphSnapshot.ITransaction | undefined;
  let roots: ITtscGraphDump.IRootFile[] = [];
  let sent: typeof roots | undefined;
  const advance = (changed: Shard[], deletes: string[] = []): void => {
    for (const key of deletes) population.delete(key);
    for (const value of changed) population.set(value.key, value);
    const shards = [...population.values()];
    const build = (...args: Parameters<typeof transaction>) => {
      const built = transaction(...args);
      built.universe = { configs: [], roots };
      built.generation = generation(built);
      return built;
    };
    // The producer leaves out what the store holds; the cold one gets it all.
    const held = sent === roots;
    sent = roots;
    const delta = build(
      shards,
      (previous?.sequence ?? 0) + 1,
      previous,
      changed,
      deletes,
    );
    delta.manifest = undefined;
    if (held) delta.universe = undefined;
    model = store.applyProjection(delta, (dump, changes) => {
      assert.deepEqual(dump.provenance.universe, { configs: [], roots });
      assert.equal(
        dump.provenance.universe === changes?.base.provenance.universe,
        held,
      );
      // The path without a delta compares every fact with its own past.
      compared = TtscGraphMemory.fromResident(dump, compared);
      return TtscGraphMemory.fromResident(dump, model, changes);
    });
    previous = delta;
    const cold = TtscGraphMemory.from(
      new TtscGraphShardStore().apply(build(shards, 1)),
    );
    for (const node of cold.nodes) seen.set(node.id, node);
    for (const advanced of [model, compared!]) {
      equivalent(advanced, cold);
      for (const [id, { name, qualifiedName }] of seen) {
        const handle = qualifiedName ?? name;
        assert.deepEqual(advanced.node(id), cold.node(id));
        assert.deepEqual(advanced.named(name), cold.named(name));
        assert.deepEqual(advanced.symbols(handle), cold.symbols(handle));
        assert.deepEqual(advanced.incoming(id), cold.incoming(id));
        assert.deepEqual(advanced.outgoing(id), cold.outgoing(id));
      }
    }
  };
  const calls = (from: Shard, to: Shard): void => {
    from.edges.push({
      from: from.nodes[0]!.id,
      to: to.nodes[0]!.id,
      kind: "calls",
    });
  };

  const main = shard("src/m/index.ts", "Main"),
    left = shard("src/b/index.ts", "Left"),
    right = shard("src/c.ts", "Right"),
    metadata: Shard = {
      key: "metadata",
      nodes: [external("node_modules/dep/index.d.ts", "Right")],
      edges: [],
      diagnostics: [],
    };
  main.nodes.push({
    id: main.key + "#module:module",
    name: "module",
    kind: "module",
    file: main.key,
    external: false,
  });
  main.edges.push(
    { from: main.nodes[1]!.id, to: right.nodes[0]!.id, kind: "exports" },
    { from: main.nodes[0]!.id, to: metadata.nodes[0]!.id, kind: "calls" },
  );
  calls(main, left);
  calls(right, main);
  advance([main, left, right, metadata]);
  // An exported declaration of a dependency is not one of the project.
  assert.deepEqual(
    model!
      .exported()
      .map((node) => node.name)
      .sort(),
    ["Left", "Main", "Right"],
  );
  assert.deepEqual(model!.symbols(model!.node(main.key)!.name), []);

  // A renamed declaration, and with it the edge of the shard that names it.
  const renamed = shard(left.key, "Renamed"),
    recalled = structuredClone(main);
  recalled.edges.pop();
  calls(recalled, renamed);
  advance([renamed, recalled]);

  // Additions that sort before and after every other file.
  const first = shard("a/index.ts", "Right"),
    last = shard("z/index.ts", "Main");
  calls(first, last);
  calls(last, renamed);
  advance([last, first]);

  // The metadata shard names the file of a source shard it does not own.
  const shared = structuredClone(metadata);
  shared.nodes.push(external("lib/other.d.ts", "Other"), {
    id: "docs/c.md#part",
    name: "Right",
    kind: "markdown_section",
    file: right.key,
    external: false,
    parent: "docs/c.md",
  });
  advance([shared]);
  const edited = structuredClone(right);
  edited.nodes[0]!.signature = "(): number";
  edited.nodes.push({
    id: right.key + "#Right.member:function",
    name: "member",
    qualifiedName: "Right.member",
    kind: "function",
    file: right.key,
    external: false,
  });
  advance([edited]);

  roots = [{ config: "tsconfig.json", file: main.key }];
  const before = model!;
  advance([]);
  assert.equal(model!.node(main.nodes[0]!.id), before.node(main.nodes[0]!.id));

  // An emptied source keeps its shard, and the metadata keeps its file alive.
  const unexported = structuredClone(recalled),
    emptied = structuredClone(edited);
  unexported.edges = unexported.edges.filter((edge) => edge.kind !== "exports");
  emptied.nodes = [];
  emptied.edges = [];
  advance([unexported, emptied]);
  advance([metadata]);
  advance([right]);
  const detached = structuredClone(last);
  detached.edges = [];
  const alone = structuredClone(unexported);
  alone.edges = alone.edges.filter((edge) => edge.to !== renamed.nodes[0]!.id);
  advance([detached, alone], [renamed.key]);
  advance([], [first.key, detached.key]);
}

/**
 * The work of replacing one shard of 201, with relations edges per declaration
 * between the others.
 *
 * Every sort's comparisons and every map write are counted at the built-ins, so
 * the count holds however the model divides its passes.
 */
function deltaWork(relations: number): { comparisons: number; writes: number } {
  const kinds = [
    "accesses",
    "calls",
    "doc_ref",
    "exports",
    "extends",
    "implements",
    "instantiates",
    "type_ref",
  ] as const;
  const others = Array.from({ length: 200 }, (_, index) =>
    shard("src/other" + String(index).padStart(3, "0") + ".ts", "Other"),
  );
  for (const [index, other] of others.entries())
    for (const kind of kinds.slice(0, relations))
      other.edges.push({
        from: other.nodes[0]!.id,
        to: others[(index + 1) % others.length]!.nodes[0]!.id,
        kind,
      });
  const target = shard("src/other100a.ts", "Target");
  target.edges.push({
    from: target.nodes[0]!.id,
    to: others[0]!.nodes[0]!.id,
    kind: "calls",
  });
  const store = new TtscGraphShardStore();
  const initial = transaction([...others, target], 1);
  const model = project(store, initial);
  const changed = structuredClone(target);
  changed.nodes[0]!.signature = "(): number";
  const delta = transaction([...others, changed], 2, initial, [changed]);
  delta.manifest = undefined;
  delta.universe = undefined;

  const sort = Array.prototype.sort;
  const set = Map.prototype.set;
  let comparisons = 0;
  let writes = 0;
  Array.prototype.sort = function <T>(
    this: T[],
    compare?: (left: T, right: T) => number,
  ): T[] {
    return sort.call(
      this,
      compare === undefined
        ? undefined
        : (left, right) => {
            comparisons++;
            return compare(left, right);
          },
    );
  };
  Map.prototype.set = function (key, value) {
    writes++;
    return set.call(this, key, value);
  };
  let next: TtscGraphMemory;
  try {
    next = project(store, delta, model);
  } finally {
    Array.prototype.sort = sort;
    Map.prototype.set = set;
  }
  assert.equal(next.node(target.nodes[0]!.id)!.signature, "(): number");
  return { comparisons, writes };
}

/**
 * The build universe grows with the project, so projecting a delta must not
 * serialize it, and comparing two of them must only when they are not one.
 */
function readsOnlyForeignUniverses(): void {
  let reads = 0;
  const universe = () => ({
    configs: [],
    roots: [{ config: "tsconfig.json", file: "src/a.ts" }],
    toJSON() {
      reads++;
      return this.roots;
    },
  });
  const held = universe();
  const source = shard("src/a.ts", "Left");
  const store = new TtscGraphShardStore();
  const initial = transaction([source], 1);
  const step = (
    tx: ITtscGraphSnapshot.ITransaction,
    previous?: TtscGraphProjection.State,
  ) =>
    store.applyProjection(tx, (dump, delta) => {
      const seen = {
        ...dump,
        provenance: { ...dump.provenance, universe: held },
      };
      const state =
        previous === undefined || delta === undefined
          ? TtscGraphProjection.create(seen)
          : TtscGraphProjection.advance(seen, previous, delta)!.state;
      return { seen, state };
    });
  const first = step(initial);
  const { seen, state } = step(
    transaction([source], 2, initial, []),
    first.state,
  );
  const component = first.state.components.get(source.key);
  const compared = (value: ITtscGraphDump.IUniverse) => {
    const provenance = { ...seen.provenance, universe: value };
    const next = TtscGraphProjection.create({ ...seen, provenance }, state);
    return next.components.get(source.key);
  };
  assert.equal(compared(held), component);
  assert.equal(reads, 0);
  assert.equal(compared(universe()), component);
  assert.equal(reads, 2);
  assert.notEqual(compared({ configs: [], roots: [] }), component);
}

type Shard = ITtscGraphSnapshot.IShard;
function external(file: string, name: string): Shard["nodes"][number] {
  return {
    id: file + "#" + name + ":function",
    name,
    kind: "function",
    file,
    external: true,
    exported: true,
  };
}
function transaction(
  shards: Shard[],
  sequence: number,
  previous?: ITtscGraphSnapshot.ITransaction,
  changed = shards,
  deletes: string[] = [],
): ITtscGraphSnapshot.ITransaction {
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
        exported: true,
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
function equivalent(actual: TtscGraphMemory, full: TtscGraphMemory): void {
  assert.deepEqual(actual.nodes, full.nodes);
  assert.deepEqual(actual.edges, full.edges);
  for (const node of full.nodes) {
    assert.deepEqual(actual.node(node.id), node);
    assert.deepEqual(actual.named(node.name), full.named(node.name));
    assert.deepEqual(
      actual.symbols(node.qualifiedName ?? node.name),
      full.symbols(node.qualifiedName ?? node.name),
    );
    assert.deepEqual(actual.incoming(node.id), full.incoming(node.id));
    assert.deepEqual(actual.outgoing(node.id), full.outgoing(node.id));
  }
  for (const target of [
    "docs/spec.md#Left",
    "docs/spec.md#Right",
    "docs/spec.md#Stable",
  ])
    assert.deepEqual(actual.citing(target), full.citing(target));
}
