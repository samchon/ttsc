import { RuntimeFilesystem } from "../launcher/internal/runtime/RuntimeFilesystem";

/**
 * The files one operation reads, each of them read and parsed once.
 *
 * A plugin load selects its configs and packages from files whose hashes it
 * reports as proof (samchon/ttsc#2482). When every reader and the hash take the
 * same bytes, what the load decided is what it recorded, and only its end has
 * to ask the disk again. A new observation takes a new instance.
 *
 * @evidence contracts/common.md#principled-implementation Every reader of a spelling receives the bytes of its first reading, so a value and the hash beside it describe one state.
 * @evidence contracts/common.md#clear-and-simple-design The readers keep their grammars and this owner keeps the bytes; neither compares texts or times.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Failed and nonregular reads leave nothing behind, and no instance outlives its operation to hide an edit.
 * @evidence contracts/common.md#meaningful-documentation The comment states why the bytes are shared and when a new instance is due.
 * @evidence contracts/portability.md#os-neutral-implementation The shared guarded read opens the native path; spellings are compared as they are.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The members state their cost.
 * @evidence contracts/performance.md#reuse-equivalent-work One read for each spelling and one parse for each grammar, however many steps ask.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The bytes and values of the files read, released with the operation that owns the instance.
 */
export class ParsedTexts {
  private readonly contents = new Map<
    string,
    Buffer | { bytes: Buffer; refusal: Error }
  >();
  private readonly values = new Map<unknown, Map<string, unknown>>();

  /**
   * The bytes of `file`, read on the first request, or `undefined` when it is
   * no regular file. Native read failures propagate.
   *
   * @param file The spelling to read.
   * @param noFollow Whether a final link is refused
   *   (`RuntimeFilesystem.readObservedRegularFile`).
   * @param reportDirectoryError Request the native directory read error.
   * @evidence contracts/common.md#principled-implementation An ordinary read may follow a refused final link. The original refusal still answers guarded requests, even after replacement.
   * @evidence contracts/common.md#clear-and-simple-design One lookup, else one guarded read.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Neither a failure nor a nonregular file is remembered as content.
   * @evidence contracts/common.md#meaningful-documentation The prose states the first reading and both other outcomes.
   * @evidence contracts/portability.md#os-neutral-implementation The shared read owns the native guards.
   * @evidence contracts/performance.md#efficient-algorithms One lookup and a single content read. An ordinary request that encounters a final link retries the open with following enabled.
   * @evidence contracts/performance.md#reuse-equivalent-work Later requests receive the same buffer, which they must not modify.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Each spelling retains a buffer and, only for followed links, the refusal until the observation ends.
   */
  public bytes(
    file: string,
    noFollow: boolean = false,
    reportDirectoryError: boolean = false,
  ): Buffer | undefined {
    const known = this.contents.get(file);
    if (known !== undefined) {
      if (Buffer.isBuffer(known)) return known;
      if (noFollow) throw known.refusal;
      return known.bytes;
    }
    // A regular file can satisfy both readers in one open. A later stat
    // cannot establish how we reached bytes already in the cache (#3184).
    try {
      const read = RuntimeFilesystem.readObservedRegularFile(
        file,
        true,
        reportDirectoryError,
      );
      if (read !== undefined) this.contents.set(file, read);
      return read;
    } catch (error) {
      if (
        noFollow ||
        !(error instanceof Error) ||
        !("code" in error) ||
        error.code !== "ELOOP"
      )
        throw error;
      const bytes = RuntimeFilesystem.readObservedRegularFile(
        file,
        false,
        reportDirectoryError,
      );
      if (bytes !== undefined)
        this.contents.set(file, { bytes, refusal: error });
      return bytes;
    }
  }

  /**
   * The value of `file` under `grammar`, parsed on the first request.
   *
   * @param file The spelling to read.
   * @param grammar Parses the UTF-8 text of a file it names in its failures. It
   *   must be one function for all requests, since it selects the value.
   * @evidence contracts/common.md#principled-implementation A value is a function of the bytes and the grammar, and both select it.
   * @evidence contracts/common.md#clear-and-simple-design One lookup, else one parse of the shared bytes.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A rejected input never reaches the grammar or a second open. A throwing grammar leaves no cached value.
   * @evidence contracts/common.md#meaningful-documentation The parameters state what the grammar receives and why it is one function.
   * @evidence contracts/portability.md#os-neutral-implementation Node decodes UTF-8 alike on every host.
   * @evidence contracts/performance.md#efficient-algorithms One decoding and one parse for each file and grammar.
   * @evidence contracts/performance.md#reuse-equivalent-work The caller receives the same value object, which it must not modify.
   * @evidence contracts/performance.md#bound-retention-and-release-resources One value for each file and grammar, released with the instance.
   */
  public of<T>(file: string, grammar: (file: string, text: string) => T): T {
    let values = this.values.get(grammar);
    if (values === undefined) this.values.set(grammar, (values = new Map()));
    if (values.has(file)) return values.get(file) as T;
    const bytes = this.bytes(file, false, true);
    if (bytes === undefined)
      throw new Error(`ttsc: expected a regular file at ${file}`);
    const value = grammar(file, bytes.toString("utf8"));
    values.set(file, value);
    return value;
  }
}
