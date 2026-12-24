import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { type ITtscGraphDump } from "../structures/ITtscGraphDump";
import { TtscGraphLayeredMap } from "./TtscGraphLayeredMap";
import type { TtscGraphReadonly } from "./TtscGraphReadonly";

type ReadFile = (file: string) => Buffer;
type Provenance = TtscGraphReadonly<
  Pick<ITtscGraphDump.IProvenance, "capabilities" | "sources">
>;
type Digests = TtscGraphLayeredMap<string, Witness>;

/** What the producer hashed of one source. */
interface Witness {
  readonly checker: string;
  readonly disk: string;
}

/**
 * Immutable, provenance-gated source lines owned by one graph snapshot.
 *
 * Declaration documentation is a display fact derived from source text, but the
 * live disk is not the snapshot the checker resolved. A file becomes readable
 * here only after its current bytes hash to `diskDigest` and the
 * compiler-decoded text hashes to `checkerDigest`. Manifest members cache both
 * success and failure, so every consumer of a `TtscGraphMemory` sees one
 * adjudication and one immutable line array. Unknown names remain uncached;
 * they have no snapshot witness to adjudicate.
 *
 * Marked UTF-16 files follow the compiler's Unicode scalar decoding: valid
 * surrogate pairs remain intact and unpaired surrogates become U+FFFD. In any
 * other file the compiler keeps bytes that are no UTF-8, so its digest covers
 * those bytes. The lines show U+FFFD in their place (samchon/ttsc#2990).
 *
 * @evidence contracts/common.md#principled-implementation Raw-byte SHA-256 establishes disk identity before compiler-equivalent BOM removal and UTF-16 scalar decoding; SHA-256 of the text as the compiler holds it, before invalid UTF-8 is replaced for display, then establishes checker identity.
 * @evidence contracts/common.md#clear-and-simple-design One snapshot reader owns provenance selection, decoding and per-file adjudication rather than letting consumers read disk independently.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing provenance or digest mismatch yields absence instead of mixing current source into old checker facts.
 * @evidence contracts/common.md#meaningful-documentation Native paragraphs explain the dual witnesses, immutable lines and cached failure behavior.
 * @evidenceExclude contracts/performance.md#efficient-algorithms lines owns hashing, decoding and splitting strategy through its private helpers.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work lines coordinates per-generation success/absence reuse; the declaration exposes that owner.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources lines controls retained per-file entries and the graph owns reader lifetime; the declaration adds no separate acquisition or release.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The type exposes a source-reading contract; lines and its helpers perform the native filesystem boundary.
 */
export class TtscGraphSourceReader {
  private readonly project: string;

  /** The witness of each source, or undefined when the producer has none. */
  private readonly digests: Digests | undefined;
  private readonly read: ReadFile;
  private readonly cache = new Map<string, readonly string[] | undefined>();

  constructor(
    project: string,
    provenance: Provenance | undefined,
    read: ReadFile = (file) => fs.readFileSync(file),
    digests?: Digests,
  ) {
    this.project = project;
    this.read = read;
    if (digests !== undefined) this.digests = digests;
    else if (provenance !== undefined && witnessed(provenance.capabilities)) {
      const witnesses = new Map<string, Witness>();
      for (const source of provenance.sources)
        witnesses.set(normalize(source.file), witnessOf(source));
      this.digests = TtscGraphLayeredMap.of(witnesses);
    }
  }

  /**
   * The reader of the next generation, which read nothing yet.
   *
   * It is undefined when the two generations do not both witness their sources
   * or both lack witnesses, because the unchanged sources then need another
   * reading of the whole provenance.
   *
   * @evidence contracts/common.md#principled-implementation The sources a delta lost and gained turn one generation's witnesses into the next one's; lines and absences adjudicated for this generation stay with it.
   * @evidence contracts/common.md#clear-and-simple-design The caller names what moved, and the reader alone knows how it holds the rest.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A change of what the producer witnesses refuses instead of keeping witnesses it no longer vouches for.
   * @evidence contracts/common.md#meaningful-documentation Native prose states that nothing read is transferred and when there is no answer.
   * @evidence contracts/performance.md#efficient-algorithms The cost is that of the moved sources.
   * @evidence contracts/performance.md#reuse-equivalent-work The witnesses of unchanged sources are shared, because a digest pair does not depend on the generation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The new reader holds no link to this one, so releasing this generation releases its lines.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation derives witnesses in memory; lines reads the files.
   */
  advance(
    capabilities: Provenance["capabilities"],
    removed: Provenance["sources"],
    added: Provenance["sources"],
  ): TtscGraphSourceReader | undefined {
    if (witnessed(capabilities) !== (this.digests !== undefined))
      return undefined;
    const changes = new Map<string, Witness | undefined>();
    for (const source of removed)
      changes.set(normalize(source.file), undefined);
    for (const source of added)
      changes.set(normalize(source.file), witnessOf(source));
    return new TtscGraphSourceReader(
      this.project,
      undefined,
      this.read,
      this.digests?.advance(changes),
    );
  }

  /**
   * Return frozen lines only when raw disk bytes and compiler-decoded text both
   * equal the checker snapshot. Missing manifest entries return absence without
   * storage or disk access. For manifest members, missing digests, read failure
   * and digest mismatch are cached absences rather than reasons to mix current
   * disk text into old graph facts.
   *
   * @evidence contracts/common.md#principled-implementation Normalized file lookup, raw hash, BOM-aware decoding with the compiler's unpaired-surrogate replacement and the hash of the compiler's own text, invalid UTF-8 included, establish both byte and semantic snapshot identity before freezing lines.
   * @evidence contracts/common.md#clear-and-simple-design One path adjudicates all source display reads, with decoding/hash helpers isolated from cache ownership.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing witnesses return absence without disk access; changed bytes remain a cached absence rather than a fallback to unverified live text.
   * @evidence contracts/common.md#meaningful-documentation Native prose distinguishes uncached unknown names from cached adjudications of manifest members.
   * @evidence contracts/portability.md#os-neutral-implementation Dump separators are normalized only for manifest lookup; Node path.resolve and fs read the project-native location without inferring case policy from OS.
   * @evidence contracts/performance.md#efficient-algorithms A first read costs linear file bytes for hashes, BOM decoding and line splitting; later lookups use the per-file map.
   * @evidence contracts/performance.md#reuse-equivalent-work Manifest-member success and absence are cached by normalized path within one immutable provenance generation; unknown names need only a map lookup and a new graph creates a new reader.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Only manifest members can enter the adjudication cache, bounding retained entries and line arrays by the snapshot source population; releasing the owning graph releases both maps.
   */
  lines(file: string): readonly string[] | undefined {
    const key = normalize(file);
    if (this.cache.has(key)) return this.cache.get(key);

    const expected = this.digests?.get(key);
    if (expected === undefined) return undefined;
    if (expected.checker === "" || expected.disk === "") {
      this.cache.set(key, undefined);
      return undefined;
    }

    let bytes: Buffer;
    try {
      bytes = this.read(path.resolve(this.project, file));
    } catch {
      this.cache.set(key, undefined);
      return undefined;
    }
    if (sha256(bytes) !== expected.disk) {
      this.cache.set(key, undefined);
      return undefined;
    }

    const source = decodeSource(bytes);
    if (sha256(source) !== expected.checker) {
      this.cache.set(key, undefined);
      return undefined;
    }

    const lines: readonly string[] = Object.freeze(
      source.toString().split(/\r\n|[\n\r\u2028\u2029]/u),
    );
    this.cache.set(key, lines);
    return lines;
  }
}

/** Whether the producer hashed both what it read and what it compiled. */
function witnessed(capabilities: Provenance["capabilities"]): boolean {
  return (
    capabilities.includes("sourceDigests") &&
    capabilities.includes("diskDigests")
  );
}

function witnessOf(source: Provenance["sources"][number]): Witness {
  return { checker: source.checkerDigest, disk: source.diskDigest };
}

function normalize(file: string): string {
  return file.replace(/\\/g, "/");
}

/**
 * The text the compiler holds for a file. Complete UTF-16 units become scalars,
 * without a trailing byte. Any other file stays bytes, because the compiler
 * replaces none of them, as a string would.
 */
function decodeSource(bytes: Buffer): string | Buffer {
  if (bytes.length >= 2) {
    const body = bytes.subarray(2, bytes.length - ((bytes.length - 2) % 2));
    if (bytes[0] === 0xff && bytes[1] === 0xfe)
      return body.toString("utf16le").toWellFormed();
    if (bytes[0] === 0xfe && bytes[1] === 0xff)
      return Buffer.from(body).swap16().toString("utf16le").toWellFormed();
  }
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xef &&
    bytes[1] === 0xbb &&
    bytes[2] === 0xbf
  )
    return bytes.subarray(3);
  return bytes;
}

function sha256(value: string | Buffer): string {
  return createHash("sha256").update(value).digest("hex");
}
