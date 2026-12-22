import fs from "node:fs";

/**
 * The texts and values one operation takes from files it reads more than once.
 *
 * A snapshot reads a configuration again to prove that it held still. Parsing
 * the same text again decides nothing, so a value stands while its file still
 * holds the text it came from. A snapshot that has just hashed a file hands its
 * bytes over, so that what it decides comes from what it recorded.
 *
 * @evidence contracts/common.md#principled-implementation A value is a function of its text, so it is returned only for a text equal to the one it was parsed from; bytes stand for a file only as long as their owner supplies them.
 * @evidence contracts/common.md#clear-and-simple-design The reader keeps the grammar; this owner supplies one text of a file and compares two of them.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No path, time or size stands for a text, and a failed parse leaves nothing behind.
 * @evidence contracts/common.md#meaningful-documentation The comment separates the reading, which proves stability, from the parse, which does not, and states what supplied bytes are for.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths are opaque keys here; the reader owns them.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The members state their cost.
 * @evidence contracts/performance.md#reuse-equivalent-work Repeated readings of an unchanged file within one operation share one parse, and a file whose bytes the operation already holds is not read.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One text and value for each distinct file, released with the operation that owns the instance.
 */
export class ParsedTexts {
  private readonly values = new Map<string, { text: string; value: unknown }>();

  /**
   * @param contents Bytes the operation has observed, by the spelling a reader
   *   asks for. Their owner fills and clears the map between two readings.
   */
  public constructor(
    private readonly contents: ReadonlyMap<string, Buffer> = new Map(),
  ) {}

  /**
   * The text of `file`: the bytes the operation has observed, or else what the
   * disk holds now. Native read failures propagate.
   *
   * @param file The spelling to read.
   * @evidence contracts/common.md#principled-implementation Supplied bytes are the content the operation recorded for this spelling; any other file is read.
   * @evidence contracts/common.md#clear-and-simple-design One lookup, else one read, decoded alike.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A spelling without supplied bytes is never answered from an earlier text.
   * @evidence contracts/common.md#meaningful-documentation The prose states both sources and the failure.
   * @evidence contracts/portability.md#os-neutral-implementation Node reads the native path and decodes UTF-8.
   * @evidence contracts/performance.md#efficient-algorithms One lookup and one decoding, and one read only without supplied bytes.
   * @evidence contracts/performance.md#reuse-equivalent-work An observed file is not read again.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The text belongs to the caller; the read closes its descriptor.
   */
  public read(file: string): string {
    return this.contents.get(file)?.toString("utf8") ?? readText(file);
  }

  /**
   * The value of `text`, which `file` holds now.
   *
   * @param file The spelling the text was read under.
   * @param text What was just read.
   * @param parse The grammar of the file, asked only for a text it has not
   *   parsed for this file last.
   * @evidence contracts/common.md#principled-implementation Text equality alone selects the earlier value.
   * @evidence contracts/common.md#clear-and-simple-design One lookup, one comparison and one replacement.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A throwing grammar propagates before anything is recorded.
   * @evidence contracts/common.md#meaningful-documentation The parameters state when the grammar runs.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths are opaque keys here; the reader owns them.
   * @evidence contracts/performance.md#efficient-algorithms A repeated text costs one comparison of its characters in place of a parse.
   * @evidence contracts/performance.md#reuse-equivalent-work The caller receives the same value object, which it must not modify.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A changed text replaces the entry of its file.
   */
  public of<T>(file: string, text: string, parse: (text: string) => T): T {
    const known = this.values.get(file);
    if (known !== undefined && known.text === text) return known.value as T;
    const value = parse(text);
    this.values.set(file, { text, value });
    return value;
  }
}

/** What the disk holds now. */
function readText(file: string): string {
  return fs.readFileSync(file, "utf8");
}
