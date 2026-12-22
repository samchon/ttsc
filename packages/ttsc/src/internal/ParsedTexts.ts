/**
 * The values one operation parsed from files it reads more than once.
 *
 * A snapshot reads a configuration again to prove that it held still. The
 * second reading must reach the disk, but parsing the same text again decides
 * nothing, so a value stands while its file still holds the text it came from.
 *
 * @evidence contracts/common.md#principled-implementation A value is a function of its text, so it is returned only for a text equal to the one it was parsed from.
 * @evidence contracts/common.md#clear-and-simple-design The reader keeps the read and the grammar; this owner only compares two texts of one file.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No path, time or size stands for a text, and a failed parse leaves nothing behind.
 * @evidence contracts/common.md#meaningful-documentation The comment separates the reading, which proves stability, from the parse, which does not.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Paths are opaque keys here; the reader owns them.
 * @evidenceExclude contracts/performance.md#efficient-algorithms The member states its cost.
 * @evidence contracts/performance.md#reuse-equivalent-work Repeated readings of an unchanged file within one operation share one parse.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One text and value for each distinct file, released with the operation that owns the instance.
 */
export class ParsedTexts {
  private readonly values = new Map<string, { text: string; value: unknown }>();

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
