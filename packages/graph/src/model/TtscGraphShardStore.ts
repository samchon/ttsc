import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import { ITtscGraphDump } from "../structures/ITtscGraphDump";
import { ITtscGraphSnapshot } from "../structures/ITtscGraphSnapshot";
import { isArtifactNodeKind } from "../structures/TtscGraphArtifactNodeKind";
import { TtscGraphReadonly } from "./TtscGraphReadonly";
import { copyGraphRecords } from "./copyGraphRecords";
import { copyGraphSnapshot } from "./copyGraphSnapshot";
import { DUMP_SCHEMA_VERSION } from "./loadGraph";

/**
 * Atomic validator and assembler for native ttscgraph shard transactions.
 *
 * A transaction is committed only after base coordinates, digests, ownership
 * and the generation identity agree. Rejected transactions preserve prior
 * state.
 *
 * @evidence contracts/common.md#principled-implementation Content digests and consecutive base coordinates qualify source-owned shards before cross-shard assembly and atomic state replacement.
 * @evidence contracts/common.md#clear-and-simple-design The store owns committed generation state; private validation and assembly helpers keep wire checks outside consumers.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Stale bases or inconsistent contents are rejected rather than merged under compensating guesses.
 * @evidence contracts/common.md#meaningful-documentation Native prose states the commit boundary and preserved prior state; public methods describe validation and canonical hashing.
 * @evidenceExclude contracts/performance.md#efficient-algorithms apply owns staged validation and assembly algorithms; this declaration defines committed state.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work apply establishes permission to reuse unchanged shard payloads.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources apply owns population replacement and the session owns store retirement; the class declaration performs no independent lifecycle transition.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation validates and assembles in-memory shard objects; no file, path or process.
 */
export class TtscGraphShardStore {
  static readonly PROTOCOL_VERSION = 1;

  private sequence: number | undefined;
  private generation: string | undefined;
  private shards = new Map<string, { reference: Reference; shard: Shard }>();

  /** The references of the committed shards, sorted by key. */
  private manifest: readonly Reference[] = [];
  private dump: TtscGraphReadonly<ITtscGraphDump> | undefined;

  /** The shard owning each node id of the committed generation. */
  private readonly owners = new Map<string, string>();

  /** How many committed edges name each node id as their target. */
  private readonly references = new Map<string, number>();

  /**
   * Validate and atomically commit one complete or base-generation delta.
   *
   * Throws on invalid coordinates, repeated changes, content/manifest mismatch
   * or inconsistent ownership. The prior generation remains committed until
   * full dump assembly succeeds. Retained shard records are detached and
   * frozen; the returned dump owns mutable copies of those records.
   *
   * @evidence contracts/common.md#principled-implementation A staged shard map validates changes, exact manifest and generation hash before assembly establishes node/edge/config ownership and commits state together.
   * @evidence contracts/common.md#clear-and-simple-design One operation owns transaction staging and the final state swap; helper validators do not independently mutate committed fields.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A bad delta is not retried against an invented base or partially applied to the resident store.
   * @evidence contracts/common.md#meaningful-documentation Native prose documents rejection causes and the unchanged-state guarantee before the tags.
   * @evidence contracts/performance.md#efficient-algorithms Staging costs what applyProjection's does; the returned mutable copy is linear in the complete dump, because its caller asked for all of it.
   * @evidence contracts/performance.md#reuse-equivalent-work Unchanged frozen shard payloads retain their validated digest in the staged map; only upserts are rehashed, while the generation manifest validates continued membership and mutable output copies cannot change retained facts.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The store retains only the current manifest's shards and coordinates; commit drops removed payloads and rejection leaves the prior generation intact.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation validates and assembles shard objects in memory and hashes JSON text with node:crypto; no file, path or process.
   */
  apply(transaction: ITtscGraphSnapshot.ITransaction): ITtscGraphDump {
    return this.applyProjection(transaction, (dump) =>
      copyGraphRecords<ITtscGraphDump>(dump),
    );
  }

  /**
   * Validate a staged immutable population and commit only after projection.
   *
   * The callback borrows store-owned frozen facts, not caller DTOs. A thrown
   * projection leaves every committed coordinate and shard unchanged. For every
   * transaction but the first, the callback also receives what it replaced.
   *
   * Only the touched shards' facts are validated and sorted. The committed ones
   * were validated when they arrived, and the retained owner and reference
   * indexes answer whether a touched fact contradicts them.
   *
   * The generation identity covers the manifest and the universe, so a producer
   * may leave out both: the store hashes its own manifest and, on a delta, the
   * universe it holds. A sent manifest only names the shard that disagrees.
   *
   * @evidence contracts/common.md#principled-implementation Transaction, manifest and ownership validation precedes projection and the synchronous commit; callback failure cannot publish a partial generation. A retained shard is frozen, so a new contradiction needs a touched node or edge, which the indexes reveal.
   * @evidence contracts/common.md#clear-and-simple-design Public mutable apply and resident immutable projection share the same staged validator and commit boundary, and an initial generation is the same transaction over an empty base.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Immutable borrowing does not remove any digest, universe, owner or edge check; apply still returns a detached mutable DTO.
   * @evidence contracts/common.md#meaningful-documentation Native prose states input ownership, callback-failure atomicity and why retained facts need no second validation.
   * @evidence contracts/performance.md#efficient-algorithms Changed shards are cloned, hashed, validated and sorted once. The rest of a transaction is one pass over the shard manifest and one comparison-free copy of each row array a touched shard contributes to.
   * @evidence contracts/performance.md#reuse-equivalent-work Retained frozen payloads keep their validation, sorted position and identity, qualifying downstream reuse independently of caller-owned transactions.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Commit retains only the current shards, their dump and its two indexes; rejected staging and callback values remain local, with prior state intact.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Hashes and validates in-memory records without filesystem or process operations.
   */
  applyProjection<T>(
    transaction: ITtscGraphSnapshot.ITransaction,
    project: (
      dump: TtscGraphReadonly<ITtscGraphDump>,
      delta: TtscGraphShardStore.IDelta | undefined,
    ) => T,
  ): T {
    this.assertCoordinates(transaction);
    const next = new Map(this.shards);
    const touched = new Set<string>();
    const removed: Shard[] = [];
    const added: Shard[] = [];
    const dropped: Reference[] = [];
    const gained: Reference[] = [];
    for (const key of transaction.deletes) {
      assertShardKey(key);
      if (touched.has(key)) {
        throw new Error(`@ttsc/graph: native transaction repeats shard ${key}`);
      }
      touched.add(key);
      const previous = next.get(key);
      if (previous === undefined) {
        throw new Error(
          `@ttsc/graph: native transaction deletes unknown shard ${key}`,
        );
      }
      next.delete(key);
      removed.push(previous.shard);
      dropped.push(previous.reference);
    }
    for (const upsert of transaction.upserts) {
      assertShardKey(upsert.shard.key);
      if (touched.has(upsert.shard.key)) {
        throw new Error(
          `@ttsc/graph: native transaction touches shard ${upsert.shard.key} more than once`,
        );
      }
      touched.add(upsert.shard.key);
      const digest = TtscGraphShardStore.shardDigest(upsert.shard);
      if (digest !== upsert.digest) {
        throw new Error(
          `@ttsc/graph: native shard ${upsert.shard.key} digest ${upsert.digest} does not match ${digest}`,
        );
      }
      const previous = next.get(upsert.shard.key);
      if (previous !== undefined) {
        removed.push(previous.shard);
        dropped.push(previous.reference);
      }
      const shard = copyGraphSnapshot(upsert.shard);
      // The generation digest reads these fields in the producer's order.
      const reference = Object.freeze({ key: shard.key, digest });
      added.push(shard);
      gained.push(reference);
      next.set(shard.key, { reference, shard });
    }

    const manifest = merge(this.manifest, dropped, gained, (left, right) =>
      compareText(left.key, right.key),
    );
    if (transaction.manifest !== undefined)
      assertManifest(transaction.manifest, next);
    const universe = transaction.universe ?? this.dump?.provenance.universe;
    if (universe === undefined) {
      throw new Error(
        "@ttsc/graph: initial native transaction carries no build universe",
      );
    }
    const generation = digest({
      tsconfig: transaction.tsconfig,
      producer: transaction.producer,
      capabilities: transaction.capabilities,
      universe,
      manifest: transaction.manifest ?? manifest,
    });
    if (generation !== transaction.generation) {
      throw new Error(
        `@ttsc/graph: native generation ${transaction.generation} does not match ${generation}`,
      );
    }

    assertInputs(universe, next);
    const ownership = this.stageOwnership(removed, added);
    const dump = assemble(transaction, universe, this.dump, removed, added);
    const projected = project(
      dump,
      this.dump === undefined ? undefined : { base: this.dump, removed, added },
    );
    this.sequence = transaction.sequence;
    this.generation = transaction.generation;
    this.shards = next;
    this.manifest = manifest;
    this.dump = dump;
    for (const [id, owner] of ownership.owners) {
      if (owner === undefined) this.owners.delete(id);
      else this.owners.set(id, owner);
    }
    for (const [id, change] of ownership.references) {
      const count = (this.references.get(id) ?? 0) + change;
      if (count === 0) this.references.delete(id);
      else this.references.set(id, count);
    }
    return projected;
  }

  /**
   * SHA-256 over the producer's deterministic Go JSON encoding.
   *
   * JSON-serializable wire shards use producer field order and Go's escaping
   * for HTML-sensitive characters and Unicode line separators.
   *
   * @evidence contracts/common.md#principled-implementation Canonical Go-compatible JSON escaping and UTF-8 SHA-256 reproduce the producer's content witness for the supplied wire shard.
   * @evidence contracts/common.md#clear-and-simple-design One helper shares canonical digest logic with generation verification.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Digest checks compare content rather than a size/time proxy or expected fixture hash.
   * @evidence contracts/common.md#meaningful-documentation Native prose states serializability, ordering and escaping premises needed for cross-language digest equivalence.
   * @evidence contracts/performance.md#efficient-algorithms Serialization preserves the wire object's insertion order, escapes Go-sensitive characters in one text pass and hashes the resulting bytes once.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work This digest primitive computes one shard identity; apply coordinates continued reuse of validated payloads.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The digest string transfers to its caller and the canonical buffer is local to this computation.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation hashes the canonical JSON text of one shard with node:crypto; no file, path or process.
   */
  static shardDigest(shard: ITtscGraphSnapshot.IShard): string {
    return digest(shard);
  }

  private assertCoordinates(
    transaction: ITtscGraphSnapshot.ITransaction,
  ): void {
    if (transaction.protocolVersion !== TtscGraphShardStore.PROTOCOL_VERSION) {
      throw new Error(
        `@ttsc/graph: ttscgraph sends graph snapshot protocol v${String(transaction.protocolVersion)}, this client reads v${String(TtscGraphShardStore.PROTOCOL_VERSION)}`,
      );
    }
    if (transaction.schemaVersion !== DUMP_SCHEMA_VERSION) {
      throw new Error(
        `@ttsc/graph: ttscgraph sends dump schema v${String(transaction.schemaVersion)}, this client reads v${String(DUMP_SCHEMA_VERSION)}`,
      );
    }
    if (
      !Number.isSafeInteger(transaction.sequence) ||
      transaction.sequence < 1
    ) {
      throw new Error("@ttsc/graph: native transaction sequence is invalid");
    }
    if (transaction.generation === "") {
      throw new Error("@ttsc/graph: native transaction generation is empty");
    }
    if (this.sequence === undefined || this.generation === undefined) {
      if (
        transaction.sequence !== 1 ||
        transaction.baseSequence !== undefined ||
        transaction.baseGeneration !== undefined ||
        transaction.deletes.length !== 0
      ) {
        throw new Error(
          "@ttsc/graph: initial native transaction is not a complete generation",
        );
      }
      return;
    }
    if (
      transaction.sequence !== this.sequence + 1 ||
      transaction.baseSequence !== this.sequence ||
      transaction.baseGeneration !== this.generation
    ) {
      throw new Error(
        `@ttsc/graph: native transaction has stale base ${String(transaction.baseSequence)}/${String(transaction.baseGeneration)}`,
      );
    }
    if (
      transaction.project !== this.dump?.project ||
      transaction.tsconfig !== this.dump.tsconfig
    ) {
      throw new Error(
        "@ttsc/graph: native transaction changed its resident project coordinates",
      );
    }
  }

  /**
   * Validate the facts of the touched shards and the index changes they make.
   *
   * Nothing is committed here. An owner of undefined marks a node the
   * generation loses, and a reference count is the change to the committed
   * one.
   */
  private stageOwnership(
    removed: readonly Shard[],
    added: readonly Shard[],
  ): {
    owners: ReadonlyMap<string, string | undefined>;
    references: ReadonlyMap<string, number>;
  } {
    const owners = new Map<string, string | undefined>();
    const references = new Map<string, number>();
    const ownerOf = (id: string): string | undefined =>
      owners.has(id) ? owners.get(id) : this.owners.get(id);
    const refer = (id: string, change: number): void => {
      references.set(id, (references.get(id) ?? 0) + change);
    };
    for (const shard of removed) {
      for (const node of shard.nodes) owners.set(node.id, undefined);
      for (const edge of shard.edges) refer(edge.to, -1);
    }
    for (const shard of added) {
      assertShardContents(shard.key, shard);
      for (const node of shard.nodes) {
        const owner = ownerOf(node.id);
        if (owner !== undefined) {
          throw new Error(
            `@ttsc/graph: native node ${node.id} is owned by both ${owner} and ${shard.key}`,
          );
        }
        owners.set(node.id, shard.key);
      }
      for (const edge of shard.edges) refer(edge.to, 1);
    }
    for (const shard of added) {
      for (const edge of shard.edges) {
        if (ownerOf(edge.from) !== shard.key) {
          throw new Error(
            `@ttsc/graph: native shard ${shard.key} does not own edge source ${edge.from}`,
          );
        }
        if (ownerOf(edge.to) === undefined) throw absentTarget(edge.to);
      }
    }
    // An edge of a retained shard can still name a node this delta removed.
    for (const [id, owner] of owners) {
      if (
        owner === undefined &&
        (this.references.get(id) ?? 0) + (references.get(id) ?? 0) !== 0
      ) {
        throw absentTarget(id);
      }
    }
    return { owners, references };
  }
}

export namespace TtscGraphShardStore {
  /**
   * What one transaction replaced in the generation it advanced.
   *
   * Shards are borrowed from the store and frozen. A shard that was replaced
   * appears in both lists, once with its former and once with its new facts.
   *
   * @evidence contracts/common.md#principled-implementation The two lists are the complete difference between the base generation and the one the store validated, so a consumer holding a projection of the base can advance it.
   * @evidence contracts/common.md#clear-and-simple-design One base identity and two shard lists describe every edit, addition and deletion.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts The base is carried by identity, so a consumer can prove its projection describes it instead of assuming an order of calls.
   * @evidence contracts/common.md#meaningful-documentation Native prose states ownership and how a replaced shard appears.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation In-memory records only.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type describes data; applyProjection collects it.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The consumer decides what the difference lets it keep.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The value belongs to one callback and is not retained.
   */
  export interface IDelta {
    /** The committed generation this transaction advances. */
    readonly base: TtscGraphReadonly<ITtscGraphDump>;

    /** Shards of the base generation that the new one lacks or replaces. */
    readonly removed: readonly TtscGraphReadonly<ITtscGraphSnapshot.IShard>[];

    /** Shards of the new generation that the base lacked or held otherwise. */
    readonly added: readonly TtscGraphReadonly<ITtscGraphSnapshot.IShard>[];
  }
}

type Shard = TtscGraphReadonly<ITtscGraphSnapshot.IShard>;
type Reference = TtscGraphReadonly<ITtscGraphSnapshot.IShardReference>;
type Universe = TtscGraphReadonly<ITtscGraphDump.IUniverse>;

/** Require a sent manifest to name exactly the shards of the generation. */
function assertManifest(
  manifest: readonly Reference[],
  generation: ReadonlyMap<string, { reference: Reference }>,
): void {
  for (let index = 1; index < manifest.length; index++) {
    if (compareText(manifest[index - 1]!.key, manifest[index]!.key) >= 0) {
      throw new Error(
        "@ttsc/graph: native shard manifest must be strictly key-sorted",
      );
    }
  }
  if (manifest.length !== generation.size) {
    throw new Error(
      "@ttsc/graph: native shard manifest does not describe the reconstructed generation",
    );
  }
  for (const { key, digest } of manifest) {
    if (generation.get(key)?.reference.digest !== digest) {
      throw new Error(`@ttsc/graph: native shard manifest disagrees at ${key}`);
    }
  }
}

function absentTarget(id: string): Error {
  return new Error(
    `@ttsc/graph: native edge target is absent from the generation: ${id}`,
  );
}

/** Require one shard per source and config, and the universe's exact configs. */
function assertInputs(
  universe: Universe,
  generation: ReadonlyMap<string, { shard: Shard }>,
): void {
  const sourceFiles = new Set<string>();
  const configInputs = new Map<string, string>();
  for (const { shard } of generation.values()) {
    if (shard.config !== undefined) {
      if (configInputs.has(shard.config.file)) {
        throw new Error(
          `@ttsc/graph: native config ${shard.config.file} has more than one shard`,
        );
      }
      configInputs.set(shard.config.file, shard.config.digest);
    }
    if (shard.source !== undefined) {
      if (sourceFiles.has(shard.source.file)) {
        throw new Error(
          `@ttsc/graph: native source ${shard.source.file} has more than one shard`,
        );
      }
      sourceFiles.add(shard.source.file);
    }
  }
  const unmatchedConfigs = new Map(configInputs);
  for (const config of universe.configs) {
    if (
      unmatchedConfigs.get(config.file) !== config.digest ||
      !unmatchedConfigs.delete(config.file)
    ) {
      throw new Error(
        `@ttsc/graph: native config shard disagrees with universe input ${config.file}`,
      );
    }
  }
  if (unmatchedConfigs.size !== 0) {
    throw new Error(
      "@ttsc/graph: native config shards do not cover the build universe",
    );
  }
}

/** The base generation's dump with the touched shards' rows replaced. */
function assemble(
  transaction: ITtscGraphSnapshot.ITransaction,
  universe: Universe,
  base: TtscGraphReadonly<ITtscGraphDump> | undefined,
  removed: readonly Shard[],
  added: readonly Shard[],
): TtscGraphReadonly<ITtscGraphDump> {
  const sourceOf = (shard: Shard) =>
    shard.source === undefined ? [] : [shard.source];
  return Object.freeze({
    project: transaction.project,
    tsconfig: transaction.tsconfig,
    provenance: Object.freeze({
      ...copyGraphSnapshot({
        schemaVersion: transaction.schemaVersion,
        capabilities: transaction.capabilities,
        producer: transaction.producer,
      }),
      universe:
        universe === base?.provenance.universe
          ? universe
          : copyGraphSnapshot(universe),
      sources: merge(
        base?.provenance.sources ?? [],
        removed.flatMap(sourceOf),
        added.flatMap(sourceOf),
        (left, right) => compareText(left.file, right.file),
      ),
    }),
    diagnostics: merge(
      base?.diagnostics ?? [],
      removed.flatMap((shard) => shard.diagnostics),
      added.flatMap((shard) => shard.diagnostics),
      (left, right) =>
        compareText(left.file, right.file) ||
        left.line - right.line ||
        left.column - right.column ||
        left.code - right.code,
    ),
    nodes: merge(
      base?.nodes ?? [],
      removed.flatMap((shard) => shard.nodes),
      added.flatMap((shard) => shard.nodes),
      (left, right) => compareText(left.id, right.id),
    ),
    edges: merge(
      base?.edges ?? [],
      removed.flatMap((shard) => shard.edges),
      added.flatMap((shard) => shard.edges),
      (left, right) =>
        compareText(left.from, right.from) ||
        compareText(left.to, right.to) ||
        compareText(left.kind, right.kind),
    ),
  });
}

/**
 * The sorted rows of previous without the removed ones, and with the added ones
 * at their sorted places.
 *
 * Only the added rows are compared, by their own sort and one binary search
 * each. Rows that keep their place are copied without a comparison.
 */
function merge<T extends object>(
  previous: readonly T[],
  removed: readonly T[],
  added: T[],
  compare: (left: T, right: T) => number,
): readonly T[] {
  if (removed.length === 0 && added.length === 0 && Object.isFrozen(previous))
    return previous;
  const dropped = new Set(removed);
  const output: T[] = [];
  let index = 0;
  const copyUntil = (end: number): void => {
    for (; index < end; index++) {
      const row = previous[index]!;
      if (!dropped.has(row)) output.push(row);
    }
  };
  for (const row of added.sort(compare)) {
    let low = index;
    let high = previous.length;
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (compare(previous[middle]!, row) <= 0) low = middle + 1;
      else high = middle;
    }
    copyUntil(low);
    output.push(row);
  }
  copyUntil(previous.length);
  return Object.freeze(output);
}

function assertShardContents(key: string, shard: Shard): void {
  if (shard.source !== undefined && shard.config !== undefined) {
    throw new Error(
      `@ttsc/graph: native shard ${key} claims both source and config input`,
    );
  }
  if (
    shard.config !== undefined &&
    (shard.nodes.length !== 0 || shard.edges.length !== 0)
  ) {
    throw new Error(
      `@ttsc/graph: native config shard ${key} unexpectedly owns facts`,
    );
  }
  if (shard.source !== undefined) {
    for (const node of shard.nodes) {
      if (node.external || node.file !== shard.source.file) {
        throw new Error(
          `@ttsc/graph: native source shard ${key} owns node ${node.id} from ${node.file}`,
        );
      }
    }
    for (const diagnostic of shard.diagnostics) {
      if (diagnostic.file !== shard.source.file) {
        throw new Error(
          `@ttsc/graph: native source shard ${key} owns diagnostic from ${diagnostic.file}`,
        );
      }
    }
    return;
  }
  if (shard.edges.length !== 0) {
    throw new Error(
      `@ttsc/graph: native non-source shard ${key} unexpectedly owns edges`,
    );
  }
  if (shard.config !== undefined) {
    for (const diagnostic of shard.diagnostics) {
      if (diagnostic.file !== shard.config.file) {
        throw new Error(
          `@ttsc/graph: native config shard ${key} owns diagnostic from ${diagnostic.file}`,
        );
      }
    }
    return;
  }
  // The metadata shard carries the nodes no program source owns: external
  // boundary leaves, and published artifacts. An artifact has no source to be
  // owned by, so the guard that keeps authored declarations out of this shard
  // names it rather than treating "not external" as "authored".
  for (const node of shard.nodes) {
    if (!node.external && !isArtifactNodeKind(node.kind)) {
      throw new Error(
        `@ttsc/graph: native metadata shard ${key} owns authored node ${node.id}`,
      );
    }
  }
  for (const diagnostic of shard.diagnostics) {
    if (diagnostic.file !== "") {
      throw new Error(
        `@ttsc/graph: native metadata shard ${key} owns diagnostic from ${diagnostic.file}`,
      );
    }
  }
}

function assertShardKey(key: string): void {
  if (key === "" || key.includes("\0")) {
    throw new Error(`@ttsc/graph: native shard key is invalid: ${key}`);
  }
}

function compareText(left: string, right: string): number {
  if (left === right) return 0;
  const min = left.length < right.length ? left.length : right.length;
  for (let i = 0; i < min; i++) {
    const a = left.charCodeAt(i);
    const b = right.charCodeAt(i);
    if (a !== b) {
      // UTF-8 byte order matches UTF-16 code unit order below the surrogate
      // range, and neither code unit can complete a preceding high surrogate.
      if (a < 0xd800 && b < 0xd800) return a < b ? -1 : 1;
      return Buffer.compare(
        Buffer.from(left, "utf8"),
        Buffer.from(right, "utf8"),
      );
    }
  }
  return left.length < right.length ? -1 : 1;
}

function goJSON(value: unknown): string {
  return JSON.stringify(value).replace(/[<>&\u2028\u2029]/gu, (character) => {
    switch (character) {
      case "<":
        return "\\u003c";
      case ">":
        return "\\u003e";
      case "&":
        return "\\u0026";
      case "\u2028":
        return "\\u2028";
      default:
        return "\\u2029";
    }
  });
}

function digest(value: unknown): string {
  return createHash("sha256").update(goJSON(value)).digest("hex");
}
