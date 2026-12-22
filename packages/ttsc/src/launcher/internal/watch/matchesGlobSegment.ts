/**
 * Whether one segment of an include pattern matches a name. `*` stands for any
 * run of characters, `?` for one, and every other character for itself.
 *
 * Only the last star is ever tried again. The parts before it matched as early
 * in the name as they can, which leaves the most to what follows, so another
 * place for an earlier star finds nothing new.
 *
 * @param pattern The segment, without a separator; `**` is no exception here.
 * @param name The name of one file or directory.
 * @returns Whether the whole name matches.
 * @evidence contracts/common.md#principled-implementation Leftmost matches of the earlier parts are sufficient, so the answer equals that of trying every place for every star.
 * @evidence contracts/common.md#clear-and-simple-design Two positions, and where the last star stands and reached.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No length or number of stars is limited, and no character of a name is refused.
 * @evidence contracts/common.md#meaningful-documentation The prose states what each character stands for and why one star is enough to remember.
 * @evidence contracts/portability.md#os-neutral-implementation Letters are compared as given; the caller folds them where a directory ignores case.
 * @evidence contracts/performance.md#efficient-algorithms At most the length of the pattern times that of the name, however many stars there are.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each pair is asked about once; the caller keeps what it decides.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Four numbers and no copy of either text.
 */
export function matchesGlobSegment(pattern: string, name: string): boolean {
  let at = 0;
  let read = 0;
  /** The pattern after the last star, and where the name goes on after it. */
  let resume: number | undefined;
  let reached = 0;
  while (read < name.length) {
    const wanted = pattern.codePointAt(at);
    const character = name.codePointAt(read)!;
    if (wanted === STAR) {
      resume = ++at;
      reached = read;
      if (resume === pattern.length) return true;
    } else if (wanted === QUESTION_MARK || wanted === character) {
      at += widthOf(wanted);
      read += widthOf(character);
    } else if (resume !== undefined) {
      reached += widthOf(name.codePointAt(reached)!);
      at = resume;
      read = reached;
    } else return false;
  }
  while (pattern.codePointAt(at) === STAR) ++at;
  return at === pattern.length;
}

const STAR = 0x2a;
const QUESTION_MARK = 0x3f;

/** How many UTF-16 units a character takes. */
function widthOf(codePoint: number): number {
  return codePoint > 0xffff ? 2 : 1;
}
