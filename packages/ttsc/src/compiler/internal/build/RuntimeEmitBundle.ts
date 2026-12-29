import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { nativeRealpath } from "../../../internal/pathIdentity/nativeRealpath";
import { statMetadataStamp } from "../../../internal/statMetadataStamp";
import { RuntimeOutputDelivery } from "./RuntimeOutputDelivery";

/**
 * Run-owned completed emit bytes with an in-memory range index. Admitting an
 * artifact validates every byte through bounded buffers, and every read
 * verifies the range it returns; reading one module retains no other output's
 * body. A run owns its artifact independently of persistent cache collection.
 * The artifact is immutable until that run is released.
 *
 * @evidence contracts/common.md#principled-implementation A checksummed normalized range index covers the complete bounded body without gaps; each output hash is verified when the artifact is admitted whole and again when read, and an index-only opener serves readers that read through those verified reads alone.
 * @evidence contracts/common.md#clear-and-simple-design One owner handles private byte storage through one writer and one way into a run; producer admission and source ownership remain with their existing owners.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Missing names never adopt authored bytes. Outputs requiring native map lookup or colliding with the private artifact retain physical restoration.
 * @evidence contracts/common.md#meaningful-documentation The prose states run ownership, immutable storage, complete validation and body retention policy.
 * @evidence contracts/portability.md#os-neutral-implementation Native path grammar and file identity reject escapes and artifact aliases without inferring case policy from OS names.
 * @evidence contracts/performance.md#efficient-algorithms Writing and full validation visit B body bytes and N names; retained state scales with the index, and a read allocates only its requested output.
 * @evidence contracts/performance.md#reuse-equivalent-work One immutable run artifact supplies its complete admitted generation; independent run storage survives persistent cache collection.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Artifacts are capped at 128 MiB; readers retain coordinates, sizes, hashes and, once an output is read, one descriptor per artifact until release() or process exit; validation uses a 64 KiB buffer and closes its own descriptor in finally.
 */
export class RuntimeEmitBundle {
  /** Private runtime artifact; native aliases require physical restoration. */
  public static readonly filename = ".ttsc-completed-emit";
  private static readonly magic = Buffer.from("TTSCBND2");
  private static readonly maxBytes = 128 * 1024 * 1024;

  /** Physical private root represented by the relative output coordinates. */
  public readonly root: string;

  /** The root's spelling followed by a separator, for {@link locate}. */
  private readonly prefix: string;

  /** Descriptor serving reads, opened by the first one and kept for the rest. */
  private descriptor: number | undefined;

  /** Every open reader of a physical emit, including earlier index objects. */
  private static readonly reading = new Map<string, Set<RuntimeEmitBundle>>();

  /** Retain only the validated index and immutable artifact boundaries. */
  private constructor(
    root: string,
    private readonly ranges: OutputIndex,
    private readonly dataOffset: number,
  ) {
    this.root = root;
    this.prefix = this.root + path.sep;
  }

  /**
   * Can the walked outputs fit before their bytes are read (#3032)? A name is
   * escaped once for its row and again for the metadata. Each UTF-16 unit costs
   * at most seven bytes after both escapes. The fixed parts leave room for two
   * nine-digit coordinates and a digest per row, plus the envelope. Only a
   * close decision needs the exact spelling of the rows.
   *
   * @param outputs Native names and lengths in archive order.
   * @param bodyBytes Total length of the walked files.
   * @param annex Owner text that the archive will carry.
   * @param limit Maximum archive size in bytes.
   * @evidence contracts/common.md#principled-implementation The budget covers prefix, encoded metadata and bodies. The shorter flag is the minimum until source maps are read. The writer checks the final length.
   * @evidence contracts/common.md#clear-and-simple-design The writer and the size check use one envelope. Digest text has fixed width.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A conservative upper bound can accept a fit. Only encoded lengths can refuse one.
   * @evidence contracts/common.md#meaningful-documentation The comment explains the escapes and when the exact check runs.
   * @evidence contracts/portability.md#os-neutral-implementation JSON encoding accounts for native separators and Unicode in file names.
   * @evidence contracts/performance.md#efficient-algorithms One pass over lengths normally suffices. Near the limit, count each encoded row once without reading output files.
   * @evidence contracts/performance.md#reuse-equivalent-work The publication walk already supplied names, lengths and body total.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The exact check retains at most one encoded row alongside the fixed envelope.
   */
  public static fits(
    outputs: readonly { name: string; size: number }[],
    bodyBytes: number,
    annex: string,
    limit: number,
  ): boolean {
    const available = Math.min(limit, this.maxBytes) - bodyBytes;
    let upper = 512 + 7 * annex.length;
    for (const { name } of outputs) upper += 128 + 7 * name.length;
    if (upper <= available) return true;

    let used = 12 + this.metadata([], annex, true).length;
    const digest = "0".repeat(64);
    let offset = 0;
    for (const [index, { name, size }] of outputs.entries()) {
      const row = JSON.stringify([name, offset, size, digest]);
      // The empty payload already includes brackets and string quotes.
      used += Buffer.byteLength(JSON.stringify(row)) - 2 + (index ? 1 : 0);
      if (used > available) return false;
      offset += size;
    }
    return used <= available;
  }

  private static metadata(
    rows: OutputRange[],
    annex: string,
    selfMapped: boolean,
  ): Buffer {
    // Delivery depends on map ownership as well as the file ranges. One
    // checksum must cover both before either can guide a restore (#3047).
    const payload = JSON.stringify({ rows, selfMapped });
    return Buffer.from(
      JSON.stringify({
        payload,
        hash: this.digest(payload),
        annex,
        annexHash: this.digest(annex),
      }),
    );
  }

  /**
   * Write a completed emit's outputs and its owner's annex as one persistent
   * document in this artifact's format, at `file`, which must not exist. A
   * write that fails can leave an incomplete file, which the caller removes.
   *
   * WARNING (samchon/ttsc#1852): a persistent document holds raw bytes in the
   * run artifact's own layout, never encoded text. The earlier document was
   * JSON carrying every output as base64 inside a second JSON string, so each
   * warm start parsed the whole document twice and decoded every output three
   * times before writing the same bytes back out: seconds per project for
   * documents of tens of megabytes, and a third more disk. A document in this
   * layout is restored by one file copy.
   *
   * @param file Absolute path of the document to create.
   * @param outputs Relative output coordinates, each named once, and their
   *   exact bytes.
   * @param annex Owner text stored beside the index under its own checksum,
   *   such as the checksum of the record these outputs belong to.
   * @param limit Maximum total bytes. Return false before creating a file if
   *   the actual index exceeds it. The JSON flag false costs one more byte.
   * @evidence contracts/common.md#principled-implementation The document is the artifact itself: a checksummed range index, a checksummed annex and contiguous raw bodies whose hashes the index carries, so restoring it changes no byte.
   * @evidence contracts/common.md#clear-and-simple-design One layout serves persistent and run-owned storage; the cache owner keeps keying, admission, publication and the removal of its own temporary file.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An existing path is never replaced, and every reader refuses a document that is incomplete or names an output outside its root.
   * @evidence contracts/common.md#meaningful-documentation The prose states the layout, the regression it prevents, each parameter's role and what a failed write leaves.
   * @evidence contracts/portability.md#os-neutral-implementation One exclusive create and sequential writes use Node file semantics only.
   * @evidence contracts/performance.md#efficient-algorithms One hash pass over B body bytes and one sequential write; the index and annex are serialized once.
   * @evidence contracts/performance.md#reuse-equivalent-work A published document supplies every later run's artifact by copy, without re-encoding.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The encoded length is checked before opening the file. The descriptor closes in finally.
   */
  public static archive(
    file: string,
    outputs: readonly [string, Buffer][],
    annex: string,
    limit = this.maxBytes,
  ): boolean {
    let end = 0;
    const rows = outputs.map(([name, bytes]): OutputRange => {
      const offset = end;
      end += bytes.length;
      return [name, offset, bytes.length, this.digest(bytes)];
    });
    const metadata = this.metadata(rows, annex, this.ownsItsMaps(outputs));
    if (12 + metadata.length + end > Math.min(limit, this.maxBytes))
      return false;
    const prefix = Buffer.alloc(12);
    this.magic.copy(prefix);
    prefix.writeUInt32LE(metadata.length, 8);
    const fd = fs.openSync(file, "wx");
    try {
      this.writeAll(fd, prefix);
      this.writeAll(fd, metadata);
      for (const [, bytes] of outputs) this.writeAll(fd, bytes);
      return true;
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * Read a persistent document's index and annex without reading its bodies.
   * The returned index is shared with the run. Treat its entries as immutable.
   * A caller asking only for names gets a detached list in payload order.
   *
   * @param file Absolute path of a document written by {@link archive}.
   * @evidence contracts/common.md#principled-implementation Regular-file kind, size, magic, both metadata checksums, contained coordinates and ranges covering the whole body are established before any field is returned; body hashes are checked by whichever reader takes the bytes.
   * @evidence contracts/common.md#clear-and-simple-design The lookup needs the annex to decide; reading bodies is left to the restore it then chooses.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A document without an annex is refused rather than read as an empty one.
   * @evidence contracts/common.md#meaningful-documentation The prose states what is validated here and what remains for the byte reader.
   * @evidence contracts/portability.md#os-neutral-implementation Native lstat refuses links and the shared coordinate grammar refuses escapes.
   * @evidence contracts/performance.md#efficient-algorithms Reads the fixed prefix and the metadata section only, independent of body size.
   * @evidence contracts/performance.md#reuse-equivalent-work One inspection serves the lookup's validation and the chosen restore's eligibility.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The descriptor closes in finally. The inspection keeps the original header bytes through delivery. A running bundle retains only the parsed ranges.
   */
  public static inspect(file: string): InspectedDocument {
    const stat = fs.lstatSync(file, { bigint: true });
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size < 12n ||
      stat.size > BigInt(this.maxBytes)
    )
      throw new Error("invalid runtime output bundle file");
    const fd = fs.openSync(file, "r");
    try {
      const { annex, bundleable, rows, start, hash, header } = this.readIndex(
        fd,
        Number(stat.size),
      );
      const { dev, ino, size, mtimeNs } = this.checkedFile(fd, stat);
      return {
        annex,
        bundleable,
        get names() {
          return [...rows.keys()];
        },
        index: { dev, ino, rows, size, mtimeNs, start, hash, header },
      };
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * Make a persistent document a run's own artifact in `root`: a hard link to
   * the immutable document, or a copy where links are refused. Returns false,
   * leaving nothing behind, when an output coordinate aliases the artifact's
   * name there; the caller then restores ordinary files. Each output's parent
   * directory is created, since module coordinates resolve through it.
   *
   * Every body of the artifact is then verified, and a damaged one, or a
   * document published for another record meanwhile, throws. Comparing the
   * encoded header preserves the parsed index across cache age updates and
   * catches an in-place rewrite even with an unchanged timestamp (#3104).
   *
   * Only a name starting with a dot can fold to the artifact's own, whose first
   * character has no other case or normalization form, and only a name with a
   * tilde can be a short-name alias of it. Those names alone are asked of the
   * filesystem, rather than every output of a large build.
   *
   * @param file A document {@link inspect} reported as bundleable.
   * @param root The run's empty private output directory.
   * @param document What {@link inspect} answered for `file`.
   * @evidence contracts/common.md#principled-implementation The link names the document's immutable bytes and a copy is byte-identical, so the run artifact carries the document's index and hashes; native identity of the created file against each first output component that could alias it detects a name collision before any reader trusts the layout.
   * @evidence contracts/common.md#clear-and-simple-design One operation places the artifact, decides collisions, verifies what it placed and undoes its own placement.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An existing artifact is never replaced, and refusal removes the link or copy.
   * @evidence contracts/common.md#meaningful-documentation The prose states the link, the refusal, the caller's fallback and which names are asked.
   * @evidence contracts/portability.md#os-neutral-implementation Exclusive native link or copy and lstat identity carry the host's alias rules; no case policy is assumed.
   * @evidence contracts/performance.md#efficient-algorithms One link or copy, one directory creation per distinct parent, a byte comparison of the linked header and one hash of each body. Header comparison shares the body verification buffer.
   * @evidence contracts/performance.md#reuse-equivalent-work The run owns its name for the bytes, so collection of the document cannot remove an executing emit. The inspected index serves the same native file, and the opened artifact stays known to this process.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Verification closes its descriptor. A refused placement withdraws the artifact and any empty directories it created.
   */
  public static restore(
    file: string,
    root: string,
    document: InspectedDocument,
  ): boolean {
    const artifact = path.join(root, this.filename);
    const delivery = new RuntimeOutputDelivery(root);
    try {
      // A published document is immutable: it is replaced by renaming a new
      // file over its name, never rewritten. A link therefore gives the run
      // its own name for the same bytes without copying them, and removing
      // or replacing the document leaves the run's bytes in place.
      fs.linkSync(file, artifact);
    } catch {
      fs.copyFileSync(file, artifact, fs.constants.COPYFILE_EXCL);
    }
    let placed = false;
    try {
      const own = fs.lstatSync(artifact, { bigint: true });
      const parents = new Set<string>();
      const aliases = new Set<string>();
      for (const output of document.index.rows.keys()) {
        const separator = output.indexOf(path.sep);
        const first = separator < 0 ? output : output.slice(0, separator);
        if (first.startsWith(".") || first.includes("~")) aliases.add(first);
        if (separator >= 0) parents.add(path.dirname(output));
      }
      for (const name of aliases) {
        try {
          const stat = fs.lstatSync(path.join(root, name), { bigint: true });
          if (stat.dev === own.dev && stat.ino === own.ino) return false;
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
        }
      }
      for (const directory of parents)
        delivery.prepare(path.join(root, directory));
      if (this.opened(root, true, false, document) === undefined)
        throw new Error("restored runtime bundle is missing");
      placed = true;
      return true;
    } finally {
      if (!placed) {
        delivery.rollback();
        fs.unlinkSync(artifact);
      }
    }
  }

  /**
   * Restore a persistent document as ordinary files below `root`, verifying
   * each body against its recorded hash. Withdraw partial delivery on failure.
   * The caller can roll back a successful delivery if seed preparation fails.
   *
   * @param file A document written by {@link archive}.
   * @param root The run's private output directory.
   * @param restored Receives each created path, in order.
   * @param expected Record digest or full inspection to match before writing.
   * @param seed Require build information before writing and collect the
   *   original relative names for incremental reuse.
   * @evidence contracts/common.md#principled-implementation Each range is read, hashed and compared with the index before it is written exclusively, so a damaged body never becomes an output.
   * @evidence contracts/common.md#clear-and-simple-design The physical representation reads the same document the bundled one copies.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An existing file is never replaced and a mismatched body throws.
   * @evidence contracts/common.md#meaningful-documentation The prose states verification, exclusivity and the cleanup ledger.
   * @evidence contracts/portability.md#os-neutral-implementation Native joins place validated relative coordinates. Parent preparation rejects links and exclusive file creation refuses aliases.
   * @evidence contracts/performance.md#efficient-algorithms One read, hash and write per output; one output's bytes are held at a time.
   * @evidence contracts/performance.md#reuse-equivalent-work Extraction shares a proven index with inspection while its native file identity holds.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Descriptors close in finally. The delivery retains owned paths through rollback or handoff.
   */
  public static extract(
    file: string,
    root: string,
    restored: string[],
    expected?: string | InspectedDocument,
    seed?: { required: string; relativeNames: string[] },
  ): RuntimeOutputDelivery {
    const stat = fs.lstatSync(file, { bigint: true });
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size > BigInt(this.maxBytes)
    )
      throw new Error("invalid runtime output bundle file");
    const delivery = new RuntimeOutputDelivery(root, restored);
    const start = seed?.relativeNames.length;
    try {
      const fd = fs.openSync(file, "r");
      try {
        const index = this.deliveryIndex(fd, stat, expected);
        if (seed !== undefined && !index.rows.has(seed.required))
          throw new Error("missing required runtime output");
        for (const [name, offset, size, digest] of index.rows.values()) {
          const bytes = Buffer.alloc(size);
          this.readAll(fd, bytes, index.start + offset);
          if (this.digest(bytes) !== digest)
            throw new Error("invalid runtime output bundle body");
          const target = path.join(root, name);
          delivery.prepare(path.dirname(target));
          delivery.write(target, bytes);
          seed?.relativeNames.push(name);
        }
        return delivery;
      } finally {
        fs.closeSync(fd);
      }
    } catch (error) {
      delivery.rollback();
      if (seed && start !== undefined) seed.relativeNames.length = start;
      throw error;
    }
  }

  /**
   * Whether every source map a JavaScript output names is inline or that
   * output's own recorded sibling. Any other reference needs native file
   * lookup, so its build is restored as ordinary files.
   */
  private static ownsItsMaps(outputs: readonly [string, Buffer][]): boolean {
    const names = new Set(outputs.map(([name]) => name));
    return outputs.every(([name, bytes]) => {
      if (!RuntimeEmitBundle.isScript(name)) return true;
      // Locate the last nonblank line before decoding. A long URL can be
      // external, and an inline map can dwarf the script that owns it.
      let end = bytes.length;
      while (end > 0) {
        const byte = bytes[end - 1];
        if (byte === 32 || byte === 9 || byte === 10 || byte === 13) --end;
        else if (
          (byte === 0xa8 || byte === 0xa9) &&
          bytes[end - 2] === 0x80 &&
          bytes[end - 3] === 0xe2
        )
          end -= 3;
        else break;
      }
      if (end === 0) return true;
      const tail = bytes.subarray(bytes.lastIndexOf(10, end - 1) + 1, end);
      let line = tail.subarray(tail.lastIndexOf(13) + 1);
      // U+2028 and U+2029 also end a line comment. Their UTF-8 encodings
      // start with E2 and occupy three bytes. Keep large inline maps in bytes.
      if (line.includes(0xe2)) {
        const at = Math.max(
          line.lastIndexOf("\u2028"),
          line.lastIndexOf("\u2029"),
        );
        if (at !== -1) line = line.subarray(at + 3);
      }
      const marker = " sourceMappingURL=";
      let at = line.indexOf(marker);
      while (at !== -1) {
        const prefix = line.toString("utf8", Math.max(0, at - 3), at);
        if (prefix === "//#" || prefix === "//@") break;
        at = line.indexOf(marker, at + marker.length);
      }
      if (at === -1) return true;
      const start = at + marker.length;
      if (line.toString("utf8", start, start + 5) === "data:") return true;
      const url = line.toString("utf8", start).trim();
      return (
        !url ||
        url.startsWith("data:") ||
        (url === path.basename(name) + ".map" && names.has(name + ".map"))
      );
    });
  }

  /**
   * Read and validate the prefix and metadata of an open artifact of `size`
   * bytes. Even a checksummed index must describe one contiguous sequence of
   * outputs. Each name has one range, including zero-length outputs. No output
   * can be the parent directory of another.
   */
  private static readIndex(
    fd: number,
    size: number,
    expectedAnnex?: string,
  ): {
    rows: OutputIndex;
    start: number;
    hash: string;
    header: Buffer;
    annex: string;
    bundleable: boolean;
  } {
    const prefix = Buffer.alloc(12);
    this.readAll(fd, prefix, 0);
    const count = prefix.readUInt32LE(8);
    const start = 12 + count;
    if (!prefix.subarray(0, 8).equals(this.magic) || start > size)
      throw new Error("invalid runtime output bundle header");
    const header = Buffer.alloc(start);
    prefix.copy(header);
    this.readAll(fd, header.subarray(12), 12);
    const document = JSON.parse(header.toString("utf8", 12));
    if (
      typeof document.payload !== "string" ||
      document.hash !== this.digest(document.payload) ||
      typeof document.annex !== "string" ||
      document.annexHash !== this.digest(document.annex)
    )
      throw new Error("invalid runtime output bundle checksum");
    // A concurrent publication can replace the inspected path. Check the
    // record on the descriptor supplying the actual run bytes.
    if (expectedAnnex !== undefined && document.annex !== expectedAnnex)
      throw new Error("runtime cache outputs belong to another record");
    const index = JSON.parse(document.payload);
    const legacy = Array.isArray(index);
    const rows: unknown = legacy ? index : index?.rows;
    if (
      !Array.isArray(rows) ||
      (!legacy && typeof index.selfMapped !== "boolean")
    )
      throw new Error("invalid runtime output bundle population");
    // Keep the validated tuples in payload order. The membership check,
    // extraction and individual file reads all use this index (#3100).
    const ranges = new Map<string, OutputRange>();
    const lengths = new Set<number>();
    let end = 0;
    for (const row of rows) {
      if (!Array.isArray(row) || row.length !== 4)
        throw new Error("invalid runtime output bundle population");
      const [name, offset, length, hash] = row;
      if (
        typeof name !== "string" ||
        !this.safeRelative(name) ||
        typeof hash !== "string" ||
        !/^[0-9a-f]{64}$/.test(hash) ||
        ranges.has(name) ||
        offset !== end ||
        !Number.isSafeInteger(length) ||
        length < 0 ||
        length > size - start - end
      )
        throw new Error("invalid runtime output bundle population");
      ranges.set(name, row as OutputRange);
      lengths.add(name.length);
      end += length;
    }
    if (start + end !== size)
      throw new Error("invalid runtime output bundle population");
    // The parent can come last (#3099). Only a prefix ending at a native
    // separator and as long as an output can be a conflicting file.
    for (const name of ranges.keys())
      for (
        let i = name.indexOf(path.sep);
        i !== -1;
        i = name.indexOf(path.sep, i + 1)
      )
        if (lengths.has(i) && ranges.has(name.slice(0, i)))
          throw new Error("invalid runtime output bundle population");
    return {
      rows: ranges,
      start,
      header,
      hash: document.hash,
      annex: document.annex,
      // Row-only indexes carry no verified map decision. Extract them.
      bundleable: !legacy && index.selfMapped,
    };
  }

  /** Reuse ranges only for the same file. Recheck copies against the index. */
  private static deliveryIndex(
    fd: number,
    stat: fs.BigIntStats,
    expected?: string | InspectedDocument,
    buffer?: Buffer,
  ): { rows: OutputIndex; start: number } {
    if (typeof expected !== "object")
      return this.readIndex(fd, Number(stat.size), expected);
    this.checkedFile(fd, stat);
    const { index } = expected;
    if (
      this.sameFile(index, stat) &&
      this.matchesHeader(fd, index.header, buffer)
    )
      return index;
    const current = this.readIndex(fd, Number(stat.size), expected.annex);
    if (
      current.hash !== expected.index.hash ||
      current.bundleable !== expected.bundleable
    )
      throw new Error("runtime cache outputs belong to another output index");
    return current;
  }

  /** Compare the prefix and both metadata fields on the delivery descriptor. */
  private static matchesHeader(
    fd: number,
    header: Buffer,
    buffer: Buffer = Buffer.alloc(Math.min(header.length, 64 * 1024)),
  ): boolean {
    for (let at = 0; at < header.length; at += buffer.length) {
      const part = buffer.subarray(0, header.length - at);
      this.readAll(fd, part, at);
      if (!part.equals(header.subarray(at, at + part.length))) return false;
    }
    return true;
  }

  /**
   * Validate complete run storage, returning undefined only for absence.
   *
   * @evidence contracts/common.md#principled-implementation Regular-file kind, size, magic, metadata checksums, contained native coordinates and ranges covering the whole body are validated before all output hashes are streamed and compared.
   * @evidence contracts/common.md#clear-and-simple-design One opener returns the index only after the complete artifact is admitted; no partial population escapes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Corrupt, inaccessible or nonordinary storage throws; only ENOENT denotes an ordinary physical generation.
   * @evidence contracts/common.md#meaningful-documentation The prose distinguishes absence from validation failure and promises complete storage validation.
   * @evidence contracts/portability.md#os-neutral-implementation Native lstat rejects links and path grammar rejects absolute, parent, dot and drive-relative coordinates.
   * @evidence contracts/performance.md#efficient-algorithms Opening reads all B body bytes through one reusable 64 KiB buffer and parses N index entries; it retains no decoded body population.
   * @evidence contracts/performance.md#reuse-equivalent-work The returned index serves the same immutable run-owned artifact across module requests without retaining their text.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Finally attempts descriptor closure; a close failure propagates without certifying release. Bounded metadata and validation buffers are temporary, while only the range index belongs to the returned owner.
   */
  public static open(root: string): RuntimeEmitBundle | undefined {
    return this.opened(root, true, false);
  }

  /**
   * {@link open}, hashing every body only when `whole`. Without it the header,
   * the checksummed index and its ranges over exactly the body are still
   * validated.
   *
   * With `inspected`, the artifact must match its owner and outputs. The index
   * already read from the document serves while the artifact is the same native
   * file with the same encoded header. A copy or a changed header requires
   * independent validation.
   */
  private static opened(
    root: string,
    whole: boolean,
    reuse: boolean,
    inspected?: InspectedDocument,
  ): RuntimeEmitBundle | undefined {
    let file: string;
    let stat: fs.BigIntStats;
    try {
      // Two run roots may hard-link the same bytes. Bind the index to the
      // physical root, even if a caller's directory link changes its target.
      root = nativeRealpath(path.resolve(root));
      file = path.join(root, this.filename);
      stat = fs.lstatSync(file, { bigint: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
      throw error;
    }
    if (
      !stat.isFile() ||
      stat.isSymbolicLink() ||
      stat.size < 12n ||
      stat.size > BigInt(this.maxBytes)
    )
      throw new Error("invalid runtime output bundle file");
    const signature = this.signature(stat);
    if (reuse) {
      const known = this.validated.get(root);
      if (known?.signature === signature && (!whole || known.whole))
        return known.bundle;
    }
    const fd = fs.openSync(file, "r");
    try {
      const buffer = whole ? Buffer.alloc(64 * 1024) : undefined;
      const { rows, start } = this.deliveryIndex(fd, stat, inspected, buffer);
      if (buffer !== undefined) {
        for (const [, offset, size, expected] of rows.values()) {
          const hash = crypto.createHash("sha256");
          for (let read = 0; read < size; ) {
            const part = buffer.subarray(
              0,
              Math.min(buffer.length, size - read),
            );
            this.readAll(fd, part, start + offset + read);
            hash.update(part);
            read += part.length;
          }
          if (hash.digest("hex") !== expected)
            throw new Error("invalid runtime output bundle body");
        }
      }
      const bundle = new RuntimeEmitBundle(root, rows, start);
      this.validated.set(root, { signature, bundle, whole });
      return bundle;
    } finally {
      fs.closeSync(fd);
    }
  }

  /**
   * {@link open} for the owners of one run, which ask about the same artifact
   * several times: whether a generation emitted anything, its inventory, and
   * its ownership index. The artifact is validated whole once per run and file
   * state; later calls return that index while the file keeps its identity,
   * size and stamps. Every read still verifies the hash of the range it
   * returns, so a body changed afterwards is never served (samchon/ttsc#1852).
   *
   * @evidence contracts/common.md#principled-implementation The first call is a complete validation; reuse requires the same native identity, size and both stamps, and each read independently re-verifies its range hash and the file size.
   * @evidence contracts/common.md#clear-and-simple-design One memo serves the run's repeated queries; direct callers that must observe current validation keep using open.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Absence and invalid storage behave as in open; the memo never answers for a file whose metadata moved.
   * @evidence contracts/common.md#meaningful-documentation The prose states who calls it, the reuse condition and why serving stays safe.
   * @evidence contracts/portability.md#os-neutral-implementation Native bigint lstat supplies device, inode, size and nanosecond stamps.
   * @evidence contracts/performance.md#efficient-algorithms A repeated call resolves the root and checks one lstat instead of hashing every body.
   * @evidence contracts/performance.md#reuse-equivalent-work Callers in one process share one validated index per unchanged artifact.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The memo keeps one index per physical run root until release.
   */
  public static shared(root: string): RuntimeEmitBundle | undefined {
    return this.opened(root, true, true);
  }

  /**
   * {@link shared} for a reader that reads bodies only through {@link read},
   * which verifies the hash of each range it returns: an ownership index, which
   * needs the inventory and the coordinates, and serves each output it is asked
   * for through that read. Hashing every body first proves nothing that reader
   * relies on, so an artifact this process has not admitted whole is opened by
   * its validated index alone. A run's launcher admits its artifact whole when
   * it restores it, and each process that serves the run then read every body
   * twice more, a tenth of a second of a warm run on a large project.
   *
   * @evidence contracts/common.md#principled-implementation The header, both checksums and ranges covering exactly the body are validated as by open; every body a reader receives is hash-verified by read, so no unverified byte is served.
   * @evidence contracts/common.md#clear-and-simple-design The same memo serves both openers, and a whole admission answers this one too; only the body pass differs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Admission of a persistent document keeps open's complete validation; this opener never marks an artifact as validated whole, so shared still validates it before answering.
   * @evidence contracts/common.md#meaningful-documentation The prose names the reader it serves, why the body pass proves nothing for it, and where whole admission still happens.
   * @evidence contracts/portability.md#os-neutral-implementation Native bigint lstat supplies the same identity, size and stamps as shared.
   * @evidence contracts/performance.md#efficient-algorithms Opening reads the header and index only; the B body bytes are read and hashed range by range as outputs are served.
   * @evidence contracts/performance.md#reuse-equivalent-work A process reuses any index it opened for the unchanged artifact, whole or not.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The memo keeps one index per physical root until release, as for shared; no body is retained.
   */
  public static indexed(root: string): RuntimeEmitBundle | undefined {
    return this.opened(root, false, true);
  }

  /**
   * Artifacts this process opened, by path, with their metadata and whether
   * every body was validated.
   */
  private static readonly validated = new Map<
    string,
    { signature: string; bundle: RuntimeEmitBundle; whole: boolean }
  >();

  /** A cache age update can touch both timestamps without changing the file. */
  private static sameFile(
    entry: Pick<fs.BigIntStats, "dev" | "ino" | "size">,
    file: fs.BigIntStats,
  ): boolean {
    return (
      entry.dev === file.dev &&
      entry.ino === file.ino &&
      entry.size === file.size
    );
  }

  /** Bind the index to the open file even if the name was replaced. */
  private static checkedFile(
    fd: number,
    entry: fs.BigIntStats,
  ): fs.BigIntStats {
    const file = fs.fstatSync(fd, { bigint: true });
    if (!this.sameFile(entry, file) || entry.mtimeNs !== file.mtimeNs)
      throw new Error("runtime output bundle changed");
    return file;
  }

  /** Identity, size and both stamps of an artifact. */
  private static signature(stat: fs.BigIntStats): string {
    return statMetadataStamp(stat);
  }

  /**
   * Whether to list an output as a script, including preserved JSX.
   *
   * @evidence contracts/common.md#principled-implementation The bundle writer, its inventory and dependency markers classify the same four script suffixes.
   * @evidence contracts/common.md#clear-and-simple-design This predicate selects script names. The dependency producer separately requires at least one executable script.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An extension classifies an output without granting ownership or proving presence.
   * @evidence contracts/common.md#meaningful-documentation The comment distinguishes this inventory from executable JavaScript alone.
   * @evidence contracts/portability.md#os-neutral-implementation The suffix grammar applies equally to native and slash-separated names.
   * @evidence contracts/performance.md#efficient-algorithms A fixed suffix pattern needs at most a linear scan of the name.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The predicate needs no external observation or shared index.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No name or handle is retained.
   */
  public static isScript(name: string): boolean {
    return /\.(?:[cm]?js|jsx)$/i.test(name);
  }

  /**
   * Whether the index contains a native relative output name.
   *
   * @evidence contracts/common.md#principled-implementation Only an exact key in the admitted range index can supply that output.
   * @evidence contracts/common.md#clear-and-simple-design The range map owns the lookup.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A neighboring physical file cannot supply a missing range.
   * @evidence contracts/common.md#meaningful-documentation The comment states the coordinate the lookup expects.
   * @evidence contracts/portability.md#os-neutral-implementation Names use the same native spelling as the index.
   * @evidence contracts/performance.md#efficient-algorithms One map lookup without reading a body or sorting the inventory.
   * @evidence contracts/performance.md#reuse-equivalent-work The previously verified range map answers every lookup.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources No new handle or reference survives the lookup.
   */
  public hasOutput(name: string): boolean {
    return this.ranges.has(name);
  }

  /**
   * Test native relative output names in index order until one matches.
   *
   * @evidence contracts/common.md#principled-implementation A presence query needs only one matching entry in the validated range index.
   * @evidence contracts/common.md#clear-and-simple-design The caller supplies the suffix rule. Inventory ordering stays in outputs.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts This query operates only on admitted entries and does not infer a source owner.
   * @evidence contracts/common.md#meaningful-documentation Specifies the name representation and stopping condition.
   * @evidence contracts/portability.md#os-neutral-implementation The native spellings come directly from the bundle index.
   * @evidence contracts/performance.md#efficient-algorithms Visits only the prefix through the first match without sorting or copying names.
   * @evidence contracts/performance.md#reuse-equivalent-work The existing range index answers the query without opening another document.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Neither the predicate nor any name list is retained.
   */
  public someOutput(matches: (name: string) => boolean): boolean {
    for (const name of this.ranges.keys()) if (matches(name)) return true;
    return false;
  }

  /**
   * Relative JavaScript inventory in protocol order; it supplies no provenance.
   *
   * @evidence contracts/common.md#principled-implementation Only validated names with supported JavaScript suffixes enter the inventory.
   * @evidence contracts/common.md#clear-and-simple-design One projection serves inventory without recursive filesystem enumeration.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Names cannot establish which authored source produced an output.
   * @evidence contracts/common.md#meaningful-documentation The prose identifies relative protocol order and separate provenance authority.
   * @evidence contracts/portability.md#os-neutral-implementation Native separators become protocol slashes only in the returned inventory.
   * @evidence contracts/performance.md#efficient-algorithms Visits N names and sorts J JavaScript coordinates without body reads.
   * @evidence contracts/performance.md#reuse-equivalent-work The validated index supplies inventory for the immutable generation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned array belongs to its caller and no query history is retained.
   */
  public outputs(): string[] {
    const names: string[] = [];
    for (const name of this.ranges.keys())
      if (RuntimeEmitBundle.isScript(name))
        names.push(path.sep === "/" ? name : name.replaceAll(path.sep, "/"));
    return names.sort();
  }

  /**
   * The absolute private coordinate `file` names and its name below the root,
   * or null outside it. A spelling below the root's own spelling is its name by
   * construction, which every module read asks for; any other spelling resolves
   * its native parent, never the virtual output leaf. This establishes
   * containment only; inventory and provenance remain separate.
   *
   * @evidence contracts/common.md#principled-implementation The name is the suffix of a normalized spelling below the root's physical spelling, reached directly or through the native parent of the asked path.
   * @evidence contracts/common.md#clear-and-simple-design One coordinate owner serves reads and provenance validation, and callers that need the name take it here instead of deriving it again.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A coordinate outside the root returns null; the name grants no inventory membership or source ownership.
   * @evidence contracts/common.md#meaningful-documentation The prose states both routes to the name, its containment guarantee and independent ownership.
   * @evidence contracts/portability.md#os-neutral-implementation Exact comparison with the physical spelling rejects distinct native siblings without guessing case policy; parent realpath admits actual directory aliases without OS-name dispatch.
   * @evidence contracts/performance.md#efficient-algorithms A spelling below the root costs one resolve and one prefix comparison; other spellings attempt one parent realpath.
   * @evidence contracts/performance.md#reuse-equivalent-work The immutable physical root serves all coordinates without caching mutable alias observations.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each call returns its pair without retaining external alias paths.
   */
  public locate(file: string): [string, string] | null {
    const below = (candidate: string): [string, string] | null =>
      candidate.startsWith(this.prefix)
        ? [candidate, candidate.slice(this.prefix.length)]
        : null;
    const absolute = path.resolve(file);
    const direct = below(absolute);
    if (direct !== null) return direct;
    try {
      // Outside spellings are mutable even though the run root is private.
      const resolved = nativeRealpath(path.dirname(absolute));
      return below(path.join(resolved, path.basename(absolute)));
    } catch {
      return null;
    }
  }

  /**
   * Read one exact recorded output; absence grants no filesystem fallback.
   *
   * @evidence contracts/common.md#principled-implementation Exact native relative coordinates select one admitted range; the complete range must still be readable and match its content hash before UTF-8 text is returned.
   * @evidence contracts/common.md#clear-and-simple-design The index owns lookup and bounded range reading together without retaining decoded bodies.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unknown or outside names return null and cannot adopt authored bytes from the filesystem.
   * @evidence contracts/common.md#meaningful-documentation The prose states exact membership and no filesystem fallback.
   * @evidence contracts/portability.md#os-neutral-implementation Shared coordinate resolution preserves native directory aliases and rejects distinct siblings; no filename case policy is guessed.
   * @evidence contracts/performance.md#efficient-algorithms A spelling below the root costs one prefix comparison and one map lookup, other spellings an optional parent realpath; then only the requested B bytes are read and hashed through the artifact's one retained descriptor.
   * @evidence contracts/performance.md#reuse-equivalent-work One admitted immutable range index serves all reads while Node owns loaded-module caching.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The first read opens one descriptor that later reads share, held until release() or process exit. Successful reads transfer text to the caller without retaining a buffer or per-module history.
   */
  public read(file: string): string | null {
    const located = this.locate(file);
    if (located === null) return null;
    const range = this.ranges.get(located[1]);
    if (range === undefined) return null;
    // One descriptor serves every read of this artifact: opening it again for
    // each module was the largest single cost of a warm start, since a host
    // may inspect the whole artifact on every open (samchon/ttsc#1852).
    if (this.descriptor === undefined) {
      this.descriptor = fs.openSync(
        path.join(this.root, RuntimeEmitBundle.filename),
        "r",
      );
      let readers = RuntimeEmitBundle.reading.get(this.root);
      if (readers === undefined)
        RuntimeEmitBundle.reading.set(this.root, (readers = new Set()));
      readers.add(this);
    }
    // The range's own hash decides: a truncated artifact fails the read and
    // changed bytes fail the hash, so the descriptor's metadata is not asked
    // again for every module.
    const fd = this.descriptor;
    const [, offset, size, expected] = range;
    const bytes = Buffer.alloc(size);
    RuntimeEmitBundle.readAll(fd, bytes, this.dataOffset + offset);
    if (RuntimeEmitBundle.digest(bytes) !== expected)
      throw new Error("runtime output bundle changed");
    return bytes.toString("utf8");
  }

  /**
   * Drop the shared index and close every reader before giving up an emit. A
   * later read reopens the artifact. Close errors are ignored.
   *
   * @param root The run's pinned physical emit directory. Omit only when the
   *   whole process gives up its bundles. Resolving a link again at retirement
   *   could select an unrelated reader (#3309).
   * @evidence contracts/common.md#principled-implementation Each descriptor joins its root on first read. A replacement index under that root cannot hide older readers.
   * @evidence contracts/common.md#clear-and-simple-design One operation handles retirement of an individual emit and process shutdown.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is closed that this class did not open, and no removal is attempted here.
   * @evidence contracts/common.md#meaningful-documentation The prose states who calls it, why, and what a later read does.
   * @evidence contracts/portability.md#os-neutral-implementation Closing before removal satisfies hosts that refuse to remove a directory holding an open file and is harmless elsewhere.
   * @evidence contracts/performance.md#efficient-algorithms Two keyed lookups and one close per open reader of this emit. Shutdown visits all readers and drops all indexes.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Releasing handles shares no computation.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The selected index and reader group leave both maps. Other runs retain their readers until their own release or exit.
   */
  public static release(root?: string): void {
    if (root === undefined) {
      for (const directory of this.reading.keys()) this.release(directory);
      this.validated.clear();
      return;
    }
    this.validated.delete(root);
    const readers = this.reading.get(root);
    if (readers === undefined) return;
    this.reading.delete(root);
    for (const bundle of readers) {
      try {
        if (bundle.descriptor !== undefined) fs.closeSync(bundle.descriptor);
      } catch {
        // The storage is being given up; nothing reads through it again.
      }
      bundle.descriptor = undefined;
    }
  }

  /** Read an entire bounded range or reject truncated storage. */
  private static readAll(fd: number, buffer: Buffer, position: number): void {
    for (let offset = 0; offset < buffer.length; ) {
      const count = fs.readSync(
        fd,
        buffer,
        offset,
        buffer.length - offset,
        position + offset,
      );
      if (count === 0) throw new Error("truncated runtime output bundle");
      offset += count;
    }
  }

  /** Synchronous writes can be partial; finish each owned buffer. */
  private static writeAll(fd: number, buffer: Buffer): void {
    for (let offset = 0; offset < buffer.length; ) {
      const count = fs.writeSync(fd, buffer, offset, buffer.length - offset);
      if (count === 0)
        throw new Error("incomplete runtime output bundle write");
      offset += count;
    }
  }

  /**
   * Whether a native output name is a normalized private descendant.
   *
   * @evidence contracts/common.md#principled-implementation The bundle and the records naming its outputs use the same relative path grammar.
   * @evidence contracts/common.md#clear-and-simple-design One predicate checks the complete native name.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Reject dot components and roots before joining any path.
   * @evidence contracts/common.md#meaningful-documentation The comment states the spelling and containment requirements.
   * @evidence contracts/portability.md#os-neutral-implementation The native parser recognizes volume roots and separators on the consuming platform.
   * @evidence contracts/performance.md#efficient-algorithms Linear in the name length with no disk reads.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work No observation or derived index is shared across names.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate retains nothing.
   */
  public static safeRelative(name: string): boolean {
    return (
      !name.includes("\0") &&
      !name.endsWith(path.sep) &&
      path.normalize(name) === name &&
      path.parse(name).root === "" &&
      name !== "." &&
      name !== ".." &&
      !name.startsWith(".." + path.sep)
    );
  }

  /** SHA-256 over exact bytes, including UTF-8 metadata text. */
  private static digest(bytes: string | Buffer): string {
    return crypto.createHash("sha256").update(bytes).digest("hex");
  }
}

/** An output's name, the offset and size of its body, and its hash. */
type OutputRange = [name: string, offset: number, size: number, hash: string];

/** Unique relative names in the same order as the contiguous body ranges. */
type OutputIndex = ReadonlyMap<string, Readonly<OutputRange>>;

/** What {@link RuntimeEmitBundle.inspect} proved of a persistent document. */
interface InspectedDocument {
  /** Owner text stored by {@link RuntimeEmitBundle.archive}. */
  annex: string;

  /** Whether a run may use the document as its artifact unchanged. */
  bundleable: boolean;

  /** Every stored relative output coordinate. */
  readonly names: string[];

  /** The validated index, and the native file it was read from. */
  index: {
    dev: bigint;
    ino: bigint;
    header: Buffer;
    rows: OutputIndex;
    size: bigint;
    mtimeNs: bigint;
    start: number;
    hash: string;
  };
}
