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
 * missing one again. One proof serves the writes of the next second, so a pack
 * removed within that second can still cost one transform.
 *
 * @evidence contracts/common.md#principled-implementation A pack is addressed by the digest of its facts and verified on load, and every entry is written after the packs it names.
 * @evidence contracts/common.md#clear-and-simple-design One object maps between a result's facts and their stored positions; validation and store wrapping stay with their owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Unusable stored evidence has no fallback and yields no facts.
 * @evidence contracts/common.md#meaningful-documentation The comment states the layout, the write order and what an unusable pack means.
 * @evidence contracts/portability.md#os-neutral-implementation Facts are carried as JSON without reading their paths.
 * @evidence contracts/performance.md#efficient-algorithms Writing encodes each fact of a result once, and reading resolves one array position per fact.
 * @evidence contracts/performance.md#reuse-equivalent-work A fact is stored once per store and process unless its pack was removed. It is shared by reference between the results that name it, and writes within one second share the proof of a pack.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The process keeps each distinct fact it wrote or loaded, and one proof per pack, until the store is cleared or released.
 */
export class TransformFactStore {
  private readonly locations = new Map<string, IFactLocation>();
  private readonly packs = new Map<string, Promise<FactPack | undefined>>();
  private readonly proofs = new Map<string, IPackProof>();
  private open: IOpenPack | undefined;
  private writing: Promise<unknown> = Promise.resolve();

  public constructor(
    /** Store that holds the entries and their packs. */
    private readonly store: MetroCacheStore,

    /** Monotonic clock in milliseconds that ages the proof of a pack. */
    private readonly now: () => number = () => performance.now(),
  ) {}

  /**
   * Store the facts of one result and return the evidence its entry carries.
   *
   * @evidence contracts/common.md#principled-implementation The returned references exist only after every named pack was written, and after a pack proven earlier was proven again.
   * @evidence contracts/common.md#clear-and-simple-design Positions are grouped by the pack that holds them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A failed pack write rejects instead of returning a reference to nothing.
   * @evidence contracts/common.md#meaningful-documentation The comment states the effect and the result.
   * @evidence contracts/portability.md#os-neutral-implementation Only bytes are written.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the result's facts.
   * @evidence contracts/performance.md#reuse-equivalent-work Known facts are referred to, and written only when the store lost their pack.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class states what stays in memory.
   */
  public async write(evidence: TransformEvidence): Promise<StoredEvidence> {
    const locations = evidence.inputs.map((input) => this.locate(input));
    const digests = new Map(
      await Promise.all(
        [...new Set(locations.map(({ pack }) => pack))].map(
          async (pack) => [pack, await pack] as const,
        ),
      ),
    );
    await Promise.all(
      [...digests.values()].map((digest) => this.prove(digest)),
    );
    const facts: Record<string, number[]> = {};
    for (const { index, pack } of locations)
      (facts[digests.get(pack)!] ??= []).push(index);
    return { version: 2, environment: evidence.environment, facts };
  }

  /**
   * Resolve the evidence of a stored entry, or `undefined` when the entry or a
   * pack it names cannot be used.
   *
   * @evidence contracts/common.md#principled-implementation Every named position must exist in a verified pack.
   * @evidence contracts/common.md#clear-and-simple-design The result has the shape the worker attached, so Metro can write it into another store.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts One unusable reference rejects the whole entry.
   * @evidence contracts/common.md#meaningful-documentation The comment defines the undefined answer.
   * @evidence contracts/portability.md#os-neutral-implementation Facts are not interpreted here.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the named positions.
   * @evidence contracts/performance.md#reuse-equivalent-work Loaded packs serve every later entry.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The class states what stays in memory.
   */
  public async read(stored: unknown): Promise<TransformEvidence | undefined> {
    if (!isStoredEvidence(stored)) return undefined;
    const inputs: TransformEvidenceInput[] = [];
    const packs = await Promise.all(
      Object.entries(stored.facts).map(
        async ([digest, indexes]) =>
          [await this.pack(digest), indexes] as const,
      ),
    );
    for (const [pack, indexes] of packs) {
      if (pack === undefined || !Array.isArray(indexes)) return undefined;
      for (const index of indexes) {
        const fact = pack[index];
        if (fact === undefined) return undefined;
        inputs.push(fact);
      }
    }
    return { version: 1, inputs, environment: stored.environment };
  }

  /**
   * Forget every pack, because the store was cleared.
   *
   * @evidence contracts/common.md#principled-implementation A cleared store holds no pack an entry could refer to.
   * @evidence contracts/common.md#clear-and-simple-design The three maps describe the store's contents and are emptied together.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Later results write their facts again.
   * @evidence contracts/common.md#meaningful-documentation The comment states the reason.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation No path or process is involved.
   * @evidence contracts/performance.md#efficient-algorithms Three maps are emptied.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Nothing remains to reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Releases every kept fact.
   */
  public clear(): void {
    this.locations.clear();
    this.packs.clear();
    this.proofs.clear();
  }

  /** Share one proof that the store holds a pack between nearby writes. */
  private prove(digest: string): Promise<void> {
    const at = this.now();
    let proof = this.proofs.get(digest);
    if (proof === undefined || at - proof.at >= PROOF_MS) {
      const held = this.restore(digest).catch((error: unknown) => {
        this.proofs.delete(digest);
        throw error;
      });
      proof = { at, held };
      this.proofs.set(digest, proof);
    }
    return proof.held;
  }

  /** Write a pack again when the store no longer answers with it. */
  private async restore(digest: string): Promise<void> {
    const facts = await this.packs.get(digest);
    if (facts === undefined || (await this.load(digest)) !== undefined) return;
    await this.store.set(Buffer.from(digest, "hex"), {
      [TRANSFORM_FACTS_KEY]: facts,
    });
  }

  /** Where a fact is stored, after adding an unknown one to the open pack. */
  private locate(input: TransformEvidenceInput): IFactLocation {
    const text = JSON.stringify(input);
    let location = this.locations.get(text);
    if (location === undefined) {
      const open = (this.open ??= this.openPack());
      location = { index: open.texts.push(text) - 1, pack: open.written };
      open.facts.push(input);
      this.locations.set(text, location);
    }
    return location;
  }

  /** A pack that takes facts until the previous pack is written. */
  private openPack(): IOpenPack {
    const facts: TransformEvidenceInput[] = [];
    const texts: string[] = [];
    const written = this.writing.then(async () => {
      this.open = undefined;
      const digest = packDigest(texts);
      try {
        await this.store.set(Buffer.from(digest, "hex"), {
          [TRANSFORM_FACTS_KEY]: facts,
        });
      } catch (error) {
        for (const text of texts) this.locations.delete(text);
        throw error;
      }
      this.packs.set(digest, Promise.resolve(facts));
      this.proofs.set(digest, { at: this.now(), held: Promise.resolve() });
      return digest;
    });
    this.writing = written.catch(() => undefined);
    return { facts, texts, written };
  }

  /** A pack by its digest, loaded at most once while it can be used. */
  private pack(digest: string): Promise<FactPack | undefined> {
    let pack = this.packs.get(digest);
    if (pack === undefined) {
      pack = this.load(digest).then((facts) => {
        if (facts === undefined) this.packs.delete(digest);
        return facts;
      });
      this.packs.set(digest, pack);
    }
    return pack;
  }

  /** Read and verify one pack, and learn where its facts are stored. */
  private async load(digest: string): Promise<FactPack | undefined> {
    try {
      const value = await this.store.get(Buffer.from(digest, "hex"));
      if (!isRecord(value)) return undefined;
      const facts = value[TRANSFORM_FACTS_KEY];
      if (!Array.isArray(facts)) return undefined;
      const texts = facts.map((fact) => JSON.stringify(fact));
      if (packDigest(texts) !== digest) return undefined;
      const pack = Promise.resolve(digest);
      for (const [index, text] of texts.entries())
        if (!this.locations.has(text))
          this.locations.set(text, { index, pack });
      return facts;
    } catch {
      // A store that cannot answer holds no usable pack.
      return undefined;
    }
  }
}

/** Field of a stored pack that holds its facts. */
const TRANSFORM_FACTS_KEY = "unstable_ttscMetroFacts";

/** Evidence as an entry stores it: positions of its facts by pack digest. */
interface StoredEvidence {
  version: 2;
  environment: Readonly<Record<string, string>>;
  facts: Record<string, number[]>;
}

type FactPack = readonly TransformEvidenceInput[];

interface IFactLocation {
  index: number;

  /** Digest of the pack, settled once the pack is written. */
  pack: Promise<string>;
}

/** How long one proof that the store holds a pack serves later writes. */
const PROOF_MS = 1_000;

interface IPackProof {
  /** When the proof began. */
  at: number;

  /** Settles once the store holds the pack. */
  held: Promise<void>;
}

interface IOpenPack {
  facts: TransformEvidenceInput[];

  /** Encoded facts, in the order of `facts`. */
  texts: string[];

  written: Promise<string>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Only an absent volatility marker permits reuse (samchon/ttsc#2184). */
function isStoredEvidence(value: unknown): value is StoredEvidence {
  return (
    isRecord(value) &&
    value.version === 2 &&
    !("volatile" in value) &&
    isRecord(value.environment) &&
    isRecord(value.facts)
  );
}

/** Digest of a pack's JSON text, from the texts of its facts. */
function packDigest(texts: readonly string[]): string {
  return createHash("sha256")
    .update(`[${texts.join(",")}]`)
    .digest("hex");
}
