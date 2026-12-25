import assert from "node:assert/strict";
import { createHash } from "node:crypto";

import { TtscGraphLayeredMap } from "../../../../packages/graph/src/model/TtscGraphLayeredMap";
import { TtscGraphMemory } from "../../../../packages/graph/src/model/TtscGraphMemory";
import { TtscGraphProjection } from "../../../../packages/graph/src/model/TtscGraphProjection";
import type { TtscGraphReadonly } from "../../../../packages/graph/src/model/TtscGraphReadonly";
import { TtscGraphRows } from "../../../../packages/graph/src/model/TtscGraphRows";
import { TtscGraphShardStore } from "../../../../packages/graph/src/model/TtscGraphShardStore";
import { assembleGraphDump } from "../../../../packages/graph/src/model/assembleGraphDump";
import type { ITtscGraphDump } from "../../../../packages/graph/src/structures/ITtscGraphDump";
import type { ITtscGraphSnapshot } from "../../../../packages/graph/src/structures/ITtscGraphSnapshot";
import { compactTransaction } from "./internal/compactTransaction";
import type { CompleteTransaction } from "./internal/sessionTransactions";

/**
 * Verifies resident deltas retain unrelated immutable facts and index buckets.
 *
 * Only changed components may be rebuilt; retained snapshots and mutable public
 * dumps keep separate ownership.
 *
 * 1. Apply a multi-file population, then replace one source and one cross-file
 *    relation. Compare the complete projection and query indexes with full
 *    construction; inspect retained identities. Mutate public DTOs and caller
 *    inputs, then apply an empty delta without changing old models.
 * 2. Advance one model through edits, additions, deletions and metadata changes,
 *    and compare it after each step with a cold store that received only the
 *    result. Edit one project many times without a question, and compare every
 *    generation afterwards, the newest first.
 * 3. Advance a generation of 200 other shards by one shard, where the shards,
 *    rows, components and indexes that the store and the model hold fail when
 *    anything reads or copies them. The store hands on the other records
 *    themselves. Count the comparisons that place one row among 1024: none
 *    before a read (samchon/ttsc#2694). Leave the manifest and a universe the
 *    store holds out of each delta, and count how often the projection
 *    serializes that universe (samchon/ttsc#2667).
 * 4. Project a large declaration population without expanding its relations into
 *    function arguments.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual applyProjection/fromResident retain unrelated node, structural edge and ordered symbol/name/citation/relation bucket identity while changed and shortened buckets update. Public apply returns detached mutable nested records, and a one-shard delta advances the model, its indexes and the projection without reading a row or component of another shard. A dump is assembled without writing out one of its four lists.
 * @evidence contracts/testing.md#independent-expectations Literal old/new signatures, relations and counts define changes; a cold store that sorts and synthesizes the resulting shards at once defines complete projection equivalence. Identity assertions and supplied rows that refuse to be read expose unnecessary work without wall-clock thresholds. Every refusing list is read once on purpose, so a list that never reached the product fails. The held state is replaced by private name, so a renamed member fails the case instead of passing unseen.
 * @evidence contracts/testing.md#distinguishing-cases Many unrelated shards, incoming cross-edge change, changed shared-name bucket, empty delta, nested freeze, caller mutation, old-snapshot retention, a file whose facts come from two shards, an emptied and refilled source, a removed source whose file an artifact still names, a file that only re-exports and sorts before a declaring one, a delta of another base, a new row equal to a kept one, a universe-only change, generations read only after later edits, 200 unrelated shards that no edit may read, and a large structural/relation/name-index population with exact independent membership assertions.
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
  defersReadingEveryGeneration();
  leavesOtherShardsUnread();
  readsOnlyForeignUniverses();

  // A new row follows the kept one it compares equal to, as in one stable sort.
  const rows = TtscGraphRows.of(
    [
      { place: 1, name: "kept" },
      { place: 2, name: "last" },
    ],
    (left, right) => left.place - right.place,
  );
  assert.deepEqual(
    rows.advance([], [{ place: 1, name: "new" }]).all.map(({ name }) => name),
    ["kept", "new", "last"],
  );
  let comparisons = 0;
  const many = TtscGraphRows.of(
    Array.from({ length: 1024 }, (_, place) => ({ place })),
    (left, right) => {
      comparisons++;
      return left.place - right.place;
    },
  );
  const placed = many.advance([], [{ place: 511.5 }]);
  assert.equal(comparisons, 0, "an edit was placed before anything read it");
  assert.equal(placed.all[512]!.place, 511.5);
  assert.equal(placed.all, placed.all);
  assert.ok(comparisons <= 11, `${comparisons} comparisons placed one row`);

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
    const delta = compactTransaction(
      build(shards, (previous?.sequence ?? 0) + 1, previous, changed, deletes),
      held,
    );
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
    for (const advanced of [model, compared!])
      answersAlike(advanced, cold, seen);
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
  // It declares nothing, so its container follows those of declaring files.
  const barrel = shard("a/barrel.ts", "Barrel");
  barrel.nodes = [
    {
      id: barrel.key + "#module:module",
      name: "module",
      kind: "module",
      file: barrel.key,
      external: false,
    },
  ];
  advance([last, first, barrel]);
  assert.equal(model!.nodes.at(-1)!.id, barrel.key);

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
  // Its shard can also go with its edges while the metadata names its file.
  advance([edited]);
  advance([], [right.key]);
  assert.deepEqual(model!.outgoing(edited.nodes[0]!.id), []);
  advance([emptied]);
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
 * Edit, delete and recreate three sources of a small project many times and ask
 * nothing meanwhile. Every generation, the newest first, must then answer as a
 * cold store does, though none of its rows was written out at its own edit and
 * the later edits share what it holds.
 */
function defersReadingEveryGeneration(): void {
  const population = new Map<string, Shard>();
  for (let index = 0; index < 40; index++) {
    const name = String(index).padStart(2, "0");
    const other = shard(`src/other${name}.ts`, `Other${name}`);
    population.set(other.key, other);
  }
  const center = population.get("src/other20.ts")!.nodes[0]!.id;
  const store = new TtscGraphShardStore();
  const generations: { model: TtscGraphMemory; shards: Shard[] }[] = [];
  let previous: ITtscGraphSnapshot.ITransaction | undefined;
  const advance = (changed: Shard[], deletes: string[] = []): void => {
    const shards = [...population.values()];
    previous = compactTransaction(
      transaction(shards, generations.length + 1, previous, changed, deletes),
      previous !== undefined,
    );
    const model = project(store, previous, generations.at(-1)?.model);
    generations.push({ model, shards });
  };
  advance([...population.values()]);
  for (let step = 0; step < 40; step++) {
    const key = `src/other${["00a", "20a", "39a"][step % 3]!}.ts`;
    if (step % 4 === 3 && population.delete(key)) {
      advance([], [key]);
      continue;
    }
    // Two names alternate with one that never returns.
    const edited = shard(key, step % 2 === 0 ? "Right" : `Edit${step}`);
    edited.edges.push({
      from: edited.nodes[0]!.id,
      to: center,
      kind: step % 5 === 0 ? "calls" : "type_ref",
    });
    population.set(key, edited);
    advance([edited]);
  }

  const colds = generations.map(({ shards }) =>
    TtscGraphMemory.from(
      new TtscGraphShardStore().apply(transaction(shards, 1)),
    ),
  );
  const seen = new Map(
    colds.flatMap(({ nodes }) => nodes.map((node) => [node.id, node] as const)),
  );
  for (const [index, { model }] of [...generations.entries()].reverse())
    answersAlike(model, colds[index]!, seen);
}

/** Two models give one answer, also about what only other generations have. */
function answersAlike(
  actual: TtscGraphMemory,
  expected: TtscGraphMemory,
  seen: ReadonlyMap<string, TtscGraphMemory["nodes"][number]>,
): void {
  sameRows(actual, expected);
  // Every node of the expected model was seen.
  for (const [id, { name, qualifiedName }] of seen) {
    const handle = qualifiedName ?? name;
    assert.deepEqual(actual.node(id), expected.node(id));
    assert.deepEqual(actual.named(name), expected.named(name));
    assert.deepEqual(actual.symbols(handle), expected.symbols(handle));
    assert.deepEqual(actual.incoming(id), expected.incoming(id));
    assert.deepEqual(actual.outgoing(id), expected.outgoing(id));
  }
}

/**
 * Replace one shard among 200 others, whose facts refuse to be read.
 *
 * The delta names every fact that moved. The model gets a dump without readable
 * rows, and the projection, indexes and rows it advances may be looked up by
 * key but neither visited nor copied. The store advances from shards, indexes
 * and rows that refuse in the same way (samchon/ttsc#2892).
 */
function leavesOtherShardsUnread(): void {
  // Each has a name of its own, because one edit may merge an index of few keys.
  const others = Array.from({ length: 200 }, (_, index) => {
    const name = String(index).padStart(4, "0");
    return shard(`src/other${name}.ts`, `Other${name}`);
  });
  for (const other of others.slice(1))
    other.edges.push({
      from: other.nodes[0]!.id,
      to: others[0]!.nodes[0]!.id,
      kind: "calls",
    });
  const target = shard("src/other0100a.ts", "Target");
  target.edges.push({
    from: target.nodes[0]!.id,
    to: others[0]!.nodes[0]!.id,
    kind: "calls",
  });
  const store = new TtscGraphShardStore();
  const initial = transaction([...others, target], 1);
  const model = project(store, initial);
  const state = model["projection"]!;

  const refuse = (): never => assert.fail("an edit read an unrelated fact");
  const unreadShard = <T extends object>(held: T): T =>
    new Proxy(held, { get: refuse, ownKeys: refuse });
  const unreadRows = <T extends object>(rows: readonly T[]): readonly T[] =>
    new Proxy(rows, {
      get: (held, key) =>
        typeof key === "string" && /^\d+$/u.test(key)
          ? refuse()
          : Reflect.get(held, key),
    });
  // A copy that answers for one key and refuses to be visited or copied.
  const unreadKeys = <T extends object>(held: T): T => {
    const copy = Reflect.construct(held.constructor, [held]);
    for (const key of [
      "entries",
      "forEach",
      "keys",
      "values",
      Symbol.iterator,
    ] as const)
      Object.defineProperty(copy, key, { value: refuse });
    return copy;
  };
  // A cold model writes each of its maps into one layer.
  const unreadIndex = <V extends {}>(index: TtscGraphLayeredMap<string, V>) =>
    TtscGraphLayeredMap.of(
      unreadKeys(index["layers"][0] as ReadonlyMap<string, V>),
    );
  const sorted = <T extends object>(rows: TtscGraphRows<T>) =>
    TtscGraphRows.of(unreadRows(rows.all), rows["compare"]);
  const unread: TtscGraphProjection.State = {
    ...state,
    components: unreadIndex(state.components),
    nodes: sorted(state.nodes),
    edges: sorted(state.edges),
  };

  const unreadModel: TtscGraphMemory = Object.create(model, {
    projection: { value: unread },
    byId: { value: unreadIndex(model["byId"]) },
    outEdges: { value: unreadIndex(model["outEdges"]) },
    inEdges: { value: unreadIndex(model["inEdges"]) },
    byNameIndex: { value: unreadIndex(model["byNameIndex"]) },
    bySymbolIndex: { value: unreadIndex(model["bySymbolIndex"]) },
    byDocTagTarget: { value: unreadIndex(model["byDocTagTarget"]) },
  });

  const changed = structuredClone(target);
  changed.nodes[0]!.signature = "(): number";
  const delta = transaction([...others, changed], 2, initial, [changed]);

  // A dump with an unwritten row in each list, whose others refuse to be read.
  const unwritten = <T extends object>(row: T): TtscGraphRows<T> =>
    TtscGraphRows.of(unreadRows<T>(Array(8).fill(row)), () => 0).advance(
      [],
      [row],
    );
  const lazy = assembleGraphDump(delta, delta.universe, {
    sources: unwritten<TtscGraphReadonly<ITtscGraphDump.ISourceDigest>>(
      changed.source!,
    ),
    diagnostics: unwritten<TtscGraphReadonly<ITtscGraphDump.IDiagnostic>>({
      file: changed.key,
      line: 1,
      column: 1,
      code: 2322,
      category: "error",
      message: "authored",
    }),
    nodes: unwritten<TtscGraphReadonly<ITtscGraphDump.INode>>(
      changed.nodes[0]!,
    ),
    edges: unwritten<TtscGraphReadonly<ITtscGraphDump.IEdge>>(
      changed.edges[0]!,
    ),
  });
  for (const read of [
    () => lazy.nodes,
    () => lazy.edges,
    () => lazy.diagnostics,
    () => lazy.provenance.sources,
  ])
    assert.throws(read, /read an unrelated fact/);

  // What the store itself holds of the other shards refuses in the same way.
  const shards = unreadKeys(
    new Map(
      [...store["shards"]].map(([key, held]) => [
        key,
        key === target.key
          ? held
          : { digest: held.digest, shard: unreadShard(held.shard) },
      ]),
    ),
  );
  const { sources, diagnostics, nodes, edges } = store["rows"];
  const unreadStore: TtscGraphShardStore = Object.create(store, {
    shards: { value: shards },
    sources: { value: unreadKeys(store["sources"]) },
    owners: { value: unreadKeys(store["owners"]) },
    references: { value: unreadKeys(store["references"]) },
    rows: {
      value: {
        sources: sorted(sources),
        diagnostics: sorted(diagnostics),
        nodes: sorted(nodes),
        edges: sorted(edges),
      },
      writable: true,
    },
  });
  unreadStore.applyProjection(delta, () => undefined);
  assert.deepEqual(shards.get(target.key)!.shard, changed);
  assert.throws(
    () => shards.get(others[0]!.key)!.shard.nodes,
    /read an unrelated fact/,
  );
  assert.throws(() => unreadStore["dump"]!.nodes, /read an unrelated fact/);

  const { next, advanced } = store.applyProjection(delta, (dump, changes) => {
    const seen: typeof dump = Object.create(dump, {
      nodes: { get: refuse },
      edges: { get: refuse },
      diagnostics: { get: refuse },
      provenance: {
        value: Object.create(dump.provenance, { sources: { get: refuse } }),
      },
    });
    // The store hands on the records it holds, and copies the moved one only.
    const held = changes!.base.nodes;
    assert.deepEqual(
      dump.nodes.filter((node, index) => node !== held[index]),
      changed.nodes,
    );
    return {
      next: TtscGraphMemory.fromResident(seen, unreadModel, changes),
      advanced: TtscGraphProjection.advance(seen, unread, changes!)!,
    };
  });
  const id = target.nodes[0]!.id;
  assert.equal(next.node(id)!.signature, "(): number");
  assert.deepEqual(next.named("Target"), [next.node(id)]);
  // The model has the lists that refuse, so its edit read neither of them.
  assert.throws(() => next.nodes, /read an unrelated fact/);
  assert.throws(() => next.edges, /read an unrelated fact/);
  assert.deepEqual(
    [advanced.removed, advanced.added].map(({ nodes, edges }) => [
      nodes.map((node) => node.id),
      edges.map((edge) => edge.kind),
    ]),
    Array(2).fill([
      [id, target.key],
      ["calls", "contains"],
    ]),
  );
  assert.equal(advanced.state.nodes.size, state.nodes.size);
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
      // The delta's base is the store's own dump, which previous is not of.
      if (previous !== undefined && delta !== undefined)
        assert.equal(
          TtscGraphProjection.advance(seen, previous, delta),
          undefined,
        );
      const state =
        previous === undefined || delta === undefined
          ? TtscGraphProjection.create(seen)
          : TtscGraphProjection.advance(seen, previous, {
              ...delta,
              base: previous.dump,
            })!.state;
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
): CompleteTransaction {
  // Most changed shards are of the population, whose largest takes long to hash.
  const digests = new Map<Shard, string>();
  for (const shard of new Set([...shards, ...changed]))
    digests.set(shard, TtscGraphShardStore.shardDigest(shard));
  const manifest = shards
    .map((shard) => ({ key: shard.key, digest: digests.get(shard)! }))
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
      digest: digests.get(shard)!,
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
  sameRows(actual, full);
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
}
function sameRows(actual: TtscGraphMemory, full: TtscGraphMemory): void {
  assert.deepEqual(actual.nodes, full.nodes);
  assert.deepEqual(actual.edges, full.edges);
  for (const target of [
    "docs/spec.md#Left",
    "docs/spec.md#Right",
    "docs/spec.md#Stable",
  ])
    assert.deepEqual(actual.citing(target), full.citing(target));
}
