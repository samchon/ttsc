import { Buffer } from "node:buffer";
import { createHash } from "node:crypto";

import { ITtscGraphDump } from "../structures/ITtscGraphDump";
import { ITtscGraphSnapshot } from "../structures/ITtscGraphSnapshot";
import { isArtifactNodeKind } from "../structures/TtscGraphArtifactNodeKind";
import { TtscGraphOrder } from "./TtscGraphOrder";
import { TtscGraphReadonly } from "./TtscGraphReadonly";
import { TtscGraphRows } from "./TtscGraphRows";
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
  private readonly shards = new Map<string, Held>();

  /** The identity of the shard set, which toggle advances. */
  private combined: Buffer = Buffer.alloc(32);

  /** The digest of the committed universe, once a compact name needed it. */
  private universe: string | undefined;
  private dump: TtscGraphReadonly<ITtscGraphDump> | undefined;
  private rows: Rows = {
    sources: rowsOf((left, right) =>
      TtscGraphOrder.text(left.file, right.file),
    ),
    diagnostics: rowsOf(
      (left, right) =>
        TtscGraphOrder.text(left.file, right.file) ||
        left.line - right.line ||
        left.column - right.column ||
        left.code - right.code,
    ),
    nodes: rowsOf(TtscGraphOrder.nodes),
    edges: rowsOf(TtscGraphOrder.edges),
  };

  /** The committed sources, and the digest of each committed config. */
  private readonly sources = new Set<string>();
  private readonly configs = new Map<string, string>();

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
   * The generation identity covers every shard and the universe. A transaction
   * without a manifest names it by the identity of the shard set and the digest
   * of the universe, both of which the store derives from what it holds, so an
   * edit costs its own shards (samchon/ttsc#2694). One with a manifest names it
   * by a digest over the manifest and the universe, as shard protocol v1 did.
   *
   * The dump's rows are written out when they are first read, because a model
   * that advances by the delta reads none of them.
   *
   * @evidence contracts/common.md#principled-implementation Transaction, identity, input and ownership validation precedes projection and the synchronous commit; callback failure cannot publish a partial generation. Every index changes in place only after the callback returned. A retained shard is frozen, so a new contradiction needs a touched input, node or edge, which the indexes reveal.
   * @evidence contracts/common.md#clear-and-simple-design Public mutable apply and resident immutable projection share the same staged validator and commit boundary, and an initial generation is the same transaction over an empty base.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Immutable borrowing does not remove any digest, universe, owner or edge check; apply still returns a detached mutable DTO.
   * @evidence contracts/common.md#meaningful-documentation Native prose states input ownership, callback-failure atomicity and why retained facts need no second validation.
   * @evidence contracts/performance.md#efficient-algorithms Changed shards are cloned, hashed and validated once, and nothing visits the others. A sent manifest and a sent universe each cost one pass over themselves, and reading a row array writes it out once.
   * @evidence contracts/performance.md#reuse-equivalent-work Retained frozen payloads keep their validation, sorted position and identity, qualifying downstream reuse independently of caller-owned transactions.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Commit retains only the current shards, their dump and the indexes over them; rejected staging and callback values remain local, with prior state intact.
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
    // What each touched key holds in the new generation: nothing once deleted.
    const staged = new Map<string, Held | undefined>();
    const combined = Buffer.from(this.combined);
    let size = this.shards.size;
    const removed: Shard[] = [];
    const added: Shard[] = [];
    for (const key of transaction.deletes) {
      assertShardKey(key);
      if (staged.has(key)) {
        throw new Error(`@ttsc/graph: native transaction repeats shard ${key}`);
      }
      const previous = this.shards.get(key);
      if (previous === undefined) {
        throw new Error(
          `@ttsc/graph: native transaction deletes unknown shard ${key}`,
        );
      }
      staged.set(key, undefined);
      size--;
      removed.push(previous.shard);
      toggle(combined, key, previous.digest);
    }
    for (const upsert of transaction.upserts) {
      assertShardKey(upsert.shard.key);
      if (staged.has(upsert.shard.key)) {
        throw new Error(
          `@ttsc/graph: native transaction touches shard ${upsert.shard.key} more than once`,
        );
      }
      const digest = TtscGraphShardStore.shardDigest(upsert.shard);
      if (digest !== upsert.digest) {
        throw new Error(
          `@ttsc/graph: native shard ${upsert.shard.key} digest ${upsert.digest} does not match ${digest}`,
        );
      }
      const previous = this.shards.get(upsert.shard.key);
      if (previous === undefined) size++;
      else {
        removed.push(previous.shard);
        toggle(combined, upsert.shard.key, previous.digest);
      }
      const shard = copyGraphSnapshot(upsert.shard);
      added.push(shard);
      staged.set(shard.key, { digest, shard });
      toggle(combined, shard.key, digest);
    }

    if (transaction.manifest !== undefined)
      assertManifest(transaction.manifest, size, (key) =>
        staged.has(key) ? staged.get(key) : this.shards.get(key),
      );
    const held = this.dump?.provenance.universe;
    const universe = transaction.universe ?? held;
    if (universe === undefined) {
      throw new Error(
        "@ttsc/graph: initial native transaction carries no build universe",
      );
    }
    let named = universe === held ? this.universe : undefined;
    const authority = {
      tsconfig: transaction.tsconfig,
      producer: transaction.producer,
      capabilities: transaction.capabilities,
    };
    const generation = digest(
      transaction.manifest !== undefined
        ? { ...authority, universe, manifest: transaction.manifest }
        : {
            ...authority,
            universe: (named ??= digest(universe)),
            shards: combined.toString("hex"),
          },
    );
    if (generation !== transaction.generation) {
      throw new Error(
        `@ttsc/graph: native generation ${transaction.generation} does not match ${generation}`,
      );
    }

    const inputs = this.stageInputs(removed, added, universe, held);
    const ownership = this.stageOwnership(removed, added);
    const rows = advanceRows(this.rows, removed, added);
    const dump = assemble(
      transaction,
      universe === held ? universe : copyGraphSnapshot(universe),
      rows,
    );
    const projected = project(
      dump,
      this.dump === undefined ? undefined : { base: this.dump, removed, added },
    );
    this.sequence = transaction.sequence;
    this.generation = transaction.generation;
    this.combined = combined;
    this.universe = named;
    this.rows = rows;
    this.dump = dump;
    for (const [key, shard] of staged) {
      if (shard === undefined) this.shards.delete(key);
      else this.shards.set(key, shard);
    }
    for (const [file, exists] of inputs.sources) {
      if (exists) this.sources.add(file);
      else this.sources.delete(file);
    }
    for (const [file, content] of inputs.configs) {
      if (content === undefined) this.configs.delete(file);
      else this.configs.set(file, content);
    }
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
   * Require one shard per source and config, and the universe's exact configs.
   *
   * Nothing is committed here. The result tells for each touched source whether
   * the generation has it, and for each touched config its digest or, once it
   * is gone, undefined. The committed configs agree with the held universe, so
   * they are compared again only when one of the two moved.
   */
  private stageInputs(
    removed: readonly Shard[],
    added: readonly Shard[],
    universe: Universe,
    held: Universe | undefined,
  ): {
    sources: ReadonlyMap<string, boolean>;
    configs: ReadonlyMap<string, string | undefined>;
  } {
    const sources = new Map<string, boolean>();
    const configs = new Map<string, string | undefined>();
    for (const { source, config } of removed) {
      if (source !== undefined) sources.set(source.file, false);
      if (config !== undefined) configs.set(config.file, undefined);
    }
    for (const { source, config } of added) {
      if (config !== undefined) {
        const present = configs.has(config.file)
          ? configs.get(config.file)
          : this.configs.get(config.file);
        if (present !== undefined) {
          throw new Error(
            `@ttsc/graph: native config ${config.file} has more than one shard`,
          );
        }
        configs.set(config.file, config.digest);
      }
      if (source !== undefined) {
        if (sources.get(source.file) ?? this.sources.has(source.file)) {
          throw new Error(
            `@ttsc/graph: native source ${source.file} has more than one shard`,
          );
        }
        sources.set(source.file, true);
      }
    }
    if (universe === held && configs.size === 0) return { sources, configs };

    const unmatched = new Map<string, string | undefined>(this.configs);
    for (const [file, content] of configs) {
      if (content === undefined) unmatched.delete(file);
      else unmatched.set(file, content);
    }
    for (const config of universe.configs) {
      if (
        unmatched.get(config.file) !== config.digest ||
        !unmatched.delete(config.file)
      ) {
        throw new Error(
          `@ttsc/graph: native config shard disagrees with universe input ${config.file}`,
        );
      }
    }
    if (unmatched.size !== 0) {
      throw new Error(
        "@ttsc/graph: native config shards do not cover the build universe",
      );
    }
    return { sources, configs };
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
type Universe = TtscGraphReadonly<ITtscGraphDump.IUniverse>;

/** A frozen shard and the digest its content was proven by. */
interface Held {
  readonly digest: string;
  readonly shard: Shard;
}

/** Every row of one generation, in the order its dump promises. */
interface Rows {
  readonly sources: TtscGraphRows<
    TtscGraphReadonly<ITtscGraphDump.ISourceDigest>
  >;
  readonly diagnostics: TtscGraphRows<
    TtscGraphReadonly<ITtscGraphDump.IDiagnostic>
  >;
  readonly nodes: TtscGraphRows<TtscGraphReadonly<ITtscGraphDump.INode>>;
  readonly edges: TtscGraphRows<TtscGraphReadonly<ITtscGraphDump.IEdge>>;
}

function rowsOf<T extends object>(
  compare: (left: T, right: T) => number,
): TtscGraphRows<T> {
  return TtscGraphRows.of<T>(Object.freeze([]), compare);
}

/**
 * Add a shard to the identity of a set of shards, or take one of it out.
 *
 * The identity is the exclusive or of one hash for each key and digest, as the
 * producer combines them. A key is in a set once, so no two terms cancel out.
 */
function toggle(set: Buffer, key: string, digest: string): void {
  const term = createHash("sha256").update(`${key}\0${digest}`).digest();
  for (const [index, byte] of term.entries())
    set[index] = set[index]! ^ byte;
}

/** Require a sent manifest to name exactly the size shards of the generation. */
function assertManifest(
  manifest: TtscGraphReadonly<ITtscGraphSnapshot.IShardReference[]>,
  size: number,
  shardOf: (key: string) => Held | undefined,
): void {
  for (let index = 1; index < manifest.length; index++) {
    if (
      TtscGraphOrder.text(manifest[index - 1]!.key, manifest[index]!.key) >= 0
    ) {
      throw new Error(
        "@ttsc/graph: native shard manifest must be strictly key-sorted",
      );
    }
  }
  if (manifest.length !== size) {
    throw new Error(
      "@ttsc/graph: native shard manifest does not describe the reconstructed generation",
    );
  }
  for (const { key, digest } of manifest) {
    if (shardOf(key)?.digest !== digest) {
      throw new Error(`@ttsc/graph: native shard manifest disagrees at ${key}`);
    }
  }
}

function absentTarget(id: string): Error {
  return new Error(
    `@ttsc/graph: native edge target is absent from the generation: ${id}`,
  );
}

/** Replace the rows of the touched shards. */
function advanceRows(
  rows: Rows,
  removed: readonly Shard[],
  added: readonly Shard[],
): Rows {
  const advance = <T extends object>(
    base: TtscGraphRows<T>,
    of: (shard: Shard) => readonly T[],
  ) => base.advance(removed.flatMap(of), added.flatMap(of));
  return {
    sources: advance(rows.sources, (shard) =>
      shard.source === undefined ? [] : [shard.source],
    ),
    diagnostics: advance(rows.diagnostics, (shard) => shard.diagnostics),
    nodes: advance(rows.nodes, (shard) => shard.nodes),
    edges: advance(rows.edges, (shard) => shard.edges),
  };
}

/** The dump of one generation, whose rows are written out when they are read. */
function assemble(
  transaction: ITtscGraphSnapshot.ITransaction,
  universe: Universe,
  { sources, diagnostics, nodes, edges }: Rows,
): TtscGraphReadonly<ITtscGraphDump> {
  return Object.freeze({
    project: transaction.project,
    tsconfig: transaction.tsconfig,
    provenance: Object.freeze({
      ...copyGraphSnapshot({
        schemaVersion: transaction.schemaVersion,
        capabilities: transaction.capabilities,
        producer: transaction.producer,
      }),
      universe,
      get sources() {
        return sources.all;
      },
    }),
    get diagnostics() {
      return diagnostics.all;
    },
    get nodes() {
      return nodes.all;
    },
    get edges() {
      return edges.all;
    },
  });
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
