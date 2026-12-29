import { createHash } from "node:crypto";

import type { MetroCacheStore } from "./MetroCacheStore";
import type {
  TransformEvidence,
  TransformEvidenceInput,
} from "./transformEvidence";

/**
 * The input facts of one cache store's results, each stored once
 * (samchon/ttsc#2274).
 *
 * Most inputs of a module are inputs of every module. An entry therefore refers
 * to its facts by position in a pack, a list of facts stored under its own
 * SHA-256 digest. Packs lie in the same store as the entries, because a remote
 * store cannot reach a file beside a local one.
 *
 * A result's unknown facts go into the open pack. A pack closes when the
 * previous one is written, so results that arrive during a write share the next
 * pack. An entry is handed out only after its packs are written, and a failed
 * write fails it.
 *
 * A pack that is missing, altered or malformed leaves its entries without
 * evidence. Another process or a cleaner may remove one at any time, so a
 * failed load is not remembered. A later entry would name the removed pack too.
 * A write therefore proves each pack it names against the store and writes a
 * missing one again. Writers share a pending check however long it takes. A
 * verified load or write serves the next second of writes (#2999). A pack
 * removed within that second can still cost one transform.
 *
 * Every edit of a module leaves a fact that no later result names. Each
 * instance therefore releases a pack that none of its last 4,096 results used
 * (samchon/ttsc#2675). The pack stays in the store. An entry that names it
 * loads it again, and a result that needs one of its facts writes that fact
 * into another pack. Only a transform writes, so the store grows by at most the
 * facts of the entries it takes in at the same time.
 *
 * @evidence contracts/common.md#principled-implementation A pack is addressed by the digest of its facts and verified on load, and every entry is written after the packs it names.
 * @evidence contracts/common.md#clear-and-simple-design One object maps between a result's facts and their stored positions; validation and store wrapping stay with their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unusable stored evidence has no fallback and yields no facts.
 * @evidence contracts/common.md#meaningful-documentation The comment states the layout, the write order and what an unusable pack means.
 * @evidence contracts/portability.md#os-neutral-implementation Facts are carried as JSON without reading their paths.
 * @evidence contracts/performance.md#efficient-algorithms Each write encodes its facts once. Only new and cold facts need an immutable snapshot. A read resolves one position per fact and copies its module's environment.
 * @evidence contracts/performance.md#reuse-equivalent-work Each instance shares its retained facts by reference and reuses a pack's proof for one second. Copies of the adapter share the clear epoch for the same backing store.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each instance keeps packs used by its last 4,096 results. A clear releases this index and invalidates sibling indexes until their next use. The shared epoch map holds store keys weakly.
 */
export class TransformFactStore {
  private readonly locations = new Map<string, IFactLocation>();

  /** Kept packs by digest, the least recently used first. */
  private readonly packs = new Map<string, IPack>();

  /** Results written or read so far, the age of a pack's last use. */
  private results = 0;

  /** A clear ends the previous batch even if its store call is pending. */
  private generation = 0;
  private open: IOpenPack | undefined;
  private writing: Promise<unknown> = Promise.resolve();

  public constructor(
    /** Store that holds the entries and their packs. */
    private readonly store: MetroCacheStore,

    /** Monotonic clock in milliseconds that ages the proof of a pack. */
    private readonly now: () => number = () => performance.now(),

    /** Results after which a pack that none of them used is released. */
    private readonly recent: number = RECENT_RESULTS,
  ) {}

  /** Wrappers sharing these packs must also share the boundary set by clear. */
  public get epoch(): number {
    return epochs.get(this.store) ?? 0;
  }

  /**
   * Prepare the references for one result. A clear during this operation
   * retires those references before the wrapper can publish the entry.
   *
   * @evidence contracts/common.md#principled-implementation In the current epoch every referenced pack has been written or verified. A clear retires outstanding references and prevents any later write for them.
   * @evidence contracts/common.md#clear-and-simple-design Positions are grouped by the pack that holds them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed pack write rejects instead of returning a reference to nothing.
   * @evidence contracts/common.md#meaningful-documentation The comment states the effect and the result.
   * @evidence contracts/portability.md#os-neutral-implementation Only bytes are written.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the result's facts.
   * @evidence contracts/performance.md#reuse-equivalent-work Known facts are referred to, and written only when the store lost their pack.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class states what stays in memory.
   */
  public async write(evidence: TransformEvidence): Promise<StoredEvidence> {
    this.synchronize();
    const generation = this.generation;
    const environment = { ...evidence.environment };
    const wholeEnvironment = evidence.wholeEnvironment ?? null;
    const locations = evidence.inputs.map((input) => this.locate(input));
    const digests = new Map(
      await Promise.all(
        [...new Set(locations.map(({ pack }) => pack))].map(
          async (pack) => [pack, await pack.digest] as const,
        ),
      ),
    );
    if (generation === this.epoch) {
      for (const digest of digests.values()) this.use(digest);
      this.release();
      await Promise.all(
        [...digests].map(([pack, digest]) => this.prove(pack, digest)),
      );
    }
    const facts: Record<string, number[]> = {};
    for (const { index, pack } of locations)
      (facts[digests.get(pack)!] ??= []).push(index);
    return {
      version: 3,
      environment,
      wholeEnvironment,
      facts,
    };
  }

  /**
   * Resolve the evidence of a stored entry, or `undefined` when the entry or a
   * pack it names cannot be used.
   *
   * @evidence contracts/common.md#principled-implementation Each named pack must contribute a position. Check the wire format before loading and the actual array bounds after loading (#2997).
   * @evidence contracts/common.md#clear-and-simple-design The result has the shape the worker attached, so Metro can write it into another store.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts One unusable reference rejects the whole entry.
   * @evidence contracts/common.md#meaningful-documentation The comment defines the undefined answer.
   * @evidence contracts/portability.md#os-neutral-implementation Facts are not interpreted here.
   * @evidence contracts/performance.md#efficient-algorithms Two passes over positions avoid any store request for malformed references. A cold load also verifies the pack bytes.
   * @evidence contracts/performance.md#reuse-equivalent-work Recent entries share each verified pack and its proof of presence.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class states what stays in memory.
   */
  public async read(stored: unknown): Promise<TransformEvidence | undefined> {
    if (!isStoredEvidence(stored)) return undefined;
    this.synchronize();
    const references = Object.entries(stored.facts);
    for (const reference of references) {
      const [digest, indexes] = reference;
      if (
        !/^[0-9a-f]{64}$/.test(digest) ||
        !Array.isArray(indexes) ||
        indexes.length === 0
      )
        return undefined;
      // ECMAScript array indices end one below the maximum array length.
      for (const index of indexes)
        if (!Number.isInteger(index) || index < 0 || index >= 2 ** 32 - 1)
          return undefined;
      // A store may reuse its entry while the referenced packs are loading.
      reference[1] = indexes.slice();
    }
    const environment = { ...stored.environment };
    const wholeEnvironment = stored.wholeEnvironment;
    const inputs: TransformEvidenceInput[] = [];
    const packs = references.map(
      async ([digest, indexes]) => [await this.pack(digest), indexes] as const,
    );
    this.release();
    for (const [pack, indexes] of await Promise.all(packs)) {
      if (pack === undefined) return undefined;
      for (const index of indexes) {
        const fact = pack[index];
        if (fact === undefined) return undefined;
        inputs.push(fact);
      }
    }
    return {
      version: 1,
      inputs,
      environment,
      ...(wholeEnvironment === null ? {} : { wholeEnvironment }),
    };
  }

  /**
   * Forget every pack and start a new write queue (#2998). Calls already handed
   * to the store can finish, but cannot own the next batch.
   *
   * @evidence contracts/common.md#principled-implementation A cleared store holds no pack an entry could refer to.
   * @evidence contracts/common.md#clear-and-simple-design The generation separates pending writers. Pending readers check the identity of their map entry.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Later results write their facts again.
   * @evidence contracts/common.md#meaningful-documentation The comment states the reason.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path or process is involved.
   * @evidence contracts/performance.md#efficient-algorithms Two maps are emptied.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing remains to reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Releases both indexes and the queue. Siblings discard their state on next use. The weak epoch map retains no store.
   */
  public clear(): void {
    epochs.set(this.store, this.epoch + 1);
    this.synchronize();
  }

  /** A sibling wrapper may have cleared the backing store since our last use. */
  private synchronize(): void {
    const epoch = this.epoch;
    if (epoch === this.generation) return;
    this.generation = epoch;
    this.open = undefined;
    this.writing = Promise.resolve();
    this.locations.clear();
    this.packs.clear();
  }

  /** Mark a kept pack as used by the current result, and tell which it is. */
  private use(digest: string): IPack | undefined {
    const pack = this.packs.get(digest);
    if (pack === undefined) return undefined;
    pack.used = this.results;
    this.packs.delete(digest);
    this.packs.set(digest, pack);
    return pack;
  }

  /** Count one result and release the packs no recent result used. */
  private release(): void {
    ++this.results;
    for (const [digest, pack] of this.packs) {
      if (this.results - pack.used <= this.recent) return;
      this.packs.delete(digest);
      for (const text of pack.texts)
        if (this.locations.get(text)?.pack === pack)
          this.locations.delete(text);
    }
  }

  /** Share one proof that the store holds a pack between nearby writes. */
  private prove(pack: IPack, digest: string): Promise<void> {
    const previous = pack.proof;
    if (
      previous !== undefined &&
      (previous.at === undefined || this.now() - previous.at < PROOF_MS)
    )
      return previous.held;
    const proof: IPackProof = {
      held: this.restore(pack, digest).then(
        () => {
          proof.at = this.now();
        },
        (error: unknown) => {
          pack.proof = undefined;
          throw error;
        },
      ),
    };
    pack.proof = proof;
    return proof.held;
  }

  /** Write a pack again when the store no longer answers with it. */
  private async restore(pack: IPack, digest: string): Promise<void> {
    const generation = this.generation;
    if ((await this.load(digest)) !== undefined) return;
    const facts = await pack.facts;
    if (generation !== this.epoch) return;
    await this.store.set(Buffer.from(digest, "hex"), {
      [TRANSFORM_FACTS_KEY]: facts,
    });
  }

  /** Where a fact is stored, after adding an unknown one to the open pack. */
  private locate(input: TransformEvidenceInput): IFactLocation {
    const text = JSON.stringify(input);
    let location = this.locations.get(text);
    if (location === undefined) {
      const fact = snapshotFact(text);
      const open = (this.open ??= this.openPack());
      location = { index: open.pack.texts.push(text) - 1, pack: open.pack };
      open.facts.push(fact);
      this.locations.set(text, location);
    }
    return location;
  }

  /** A pack that takes facts until the previous pack is written. */
  private openPack(): IOpenPack {
    const facts: TransformEvidenceInput[] = [];
    const texts: string[] = [];
    const generation = this.generation;
    const written = this.writing.then(async () => {
      const digest = packDigest(texts);
      if (generation !== this.epoch) return digest;
      this.open = undefined;
      Object.freeze(facts);
      try {
        await this.store.set(Buffer.from(digest, "hex"), {
          [TRANSFORM_FACTS_KEY]: facts,
        });
      } catch (error) {
        if (generation === this.epoch)
          for (const text of texts)
            if (this.locations.get(text)?.pack === pack)
              this.locations.delete(text);
        throw error;
      }
      pack.proof = { at: this.now(), held: Promise.resolve() };
      if (generation !== this.epoch) return digest;
      pack.used = this.results;
      // An equal pack that a read is loading holds an older place. If this
      // result is refused for another pack, nothing else moves it from there,
      // and the release would stop at it before the older packs behind it.
      this.packs.delete(digest);
      this.packs.set(digest, pack);
      return digest;
    });
    const pack: IPack = {
      digest: written,
      facts: Promise.resolve(facts),
      texts,
      used: this.results,
    };
    this.writing = written.catch(() => undefined);
    return { facts, pack };
  }

  /**
   * The facts of a pack by its digest, loaded at most once while it can be
   * used. A loaded pack also tells where its facts are stored.
   */
  private pack(digest: string): Promise<FactPack | undefined> {
    const kept = this.use(digest);
    if (kept !== undefined) return kept.facts;
    const pack: IPack = {
      digest: Promise.resolve(digest),
      facts: this.load(digest, true).then((loaded) => {
        // A pack cleared or released meanwhile answers this read alone.
        if (this.packs.get(digest) !== pack) return loaded?.facts;
        if (loaded === undefined) {
          this.packs.delete(digest);
          return undefined;
        }
        pack.proof = { at: this.now(), held: Promise.resolve() };
        pack.texts = loaded.texts;
        for (const [index, text] of loaded.texts.entries())
          if (!this.locations.has(text))
            this.locations.set(text, { index, pack });
        return loaded.facts;
      }),
      texts: [],
      used: this.results,
    };
    this.packs.set(digest, pack);
    return pack.facts;
  }

  /** Only an admitted pack needs its own facts. A proof just checks bytes. */
  private async load(
    digest: string,
    retain = false,
  ): Promise<{ facts: FactPack; texts: string[] } | undefined> {
    try {
      // The next get may overwrite a synchronous answer before we resume.
      let value = this.store.get(Buffer.from(digest, "hex"));
      if (typeof (value as PromiseLike<unknown> | null)?.then === "function")
        value = await value;
      if (!isRecord(value)) return undefined;
      const facts = value[TRANSFORM_FACTS_KEY];
      if (!Array.isArray(facts)) return undefined;
      const texts = (facts as TransformEvidenceInput[]).map((fact) =>
        JSON.stringify(fact),
      );
      if (packDigest(texts) !== digest) return undefined;
      return {
        facts: retain ? Object.freeze(texts.map(snapshotFact)) : facts,
        texts,
      };
    } catch {
      // A store that cannot answer holds no usable pack.
      return undefined;
    }
  }
}

// Each wrapper verifies its own cold packs. A clear applies to every wrapper
// of the raw store, even across adapter copies in the same realm (#3567).
const EPOCHS = Symbol.for("@ttsc/metro/cache-store-epochs/v1");
const epochs: WeakMap<MetroCacheStore, number> = ((
  globalThis as { [EPOCHS]?: WeakMap<MetroCacheStore, number> }
)[EPOCHS] ??= new WeakMap());

/** Field of a stored pack that holds its facts. */
const TRANSFORM_FACTS_KEY = "unstable_ttscMetroFacts";

/** Evidence as an entry stores it: positions of its facts by pack digest. */
interface StoredEvidence {
  version: 3;
  environment: Readonly<Record<string, string>>;
  /** Null proves the writer checked for undeclared reads. Older entries lack it. */
  wholeEnvironment: string | null;
  facts: Record<string, number[]>;
}

type FactPack = readonly TransformEvidenceInput[];

interface IFactLocation {
  index: number;
  pack: IPack;
}

interface IPack {
  /** Settled once the pack is written. */
  digest: Promise<string>;
  facts: Promise<FactPack | undefined>;

  /** Encoded facts in their stored order, empty while the pack is loaded. */
  texts: string[];

  /** Number of the result that used the pack last. */
  used: number;

  /** Latest proof that the store holds the pack. */
  proof?: IPackProof;
}

/**
 * Results after which an unused pack is released. A release costs at most one
 * load or one written fact, so it stays rare beside this many results.
 */
const RECENT_RESULTS = 4_096;

/** How long one proof that the store holds a pack serves later writes. */
const PROOF_MS = 1_000;

interface IPackProof {
  /** Completion time in milliseconds, absent while the check is pending. */
  at?: number;

  /** Settles once the store holds the pack. */
  held: Promise<void>;
}

interface IOpenPack {
  facts: TransformEvidenceInput[];
  pack: IPack;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only an absent volatility marker permits reuse (samchon/ttsc#2184). */
function isStoredEvidence(value: unknown): value is StoredEvidence {
  return (
    isRecord(value) &&
    value.version === 3 &&
    !("volatile" in value) &&
    isRecord(value.environment) &&
    (value.wholeEnvironment === null ||
      (typeof value.wholeEnvironment === "string" &&
        /^[0-9a-f]{64}$/.test(value.wholeEnvironment))) &&
    isRecord(value.facts)
  );
}

/** Own exactly the JSON used for the digest, shared across module reads. */
function snapshotFact(text: string): TransformEvidenceInput {
  return JSON.parse(text, (_key, value: unknown) =>
    value !== null && typeof value === "object" ? Object.freeze(value) : value,
  );
}

/** Digest of a pack's JSON text, from the texts of its facts. */
function packDigest(texts: readonly string[]): string {
  return createHash("sha256")
    .update(`[${texts.join(",")}]`)
    .digest("hex");
}
