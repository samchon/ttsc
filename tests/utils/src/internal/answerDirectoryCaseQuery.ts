import type { NonSharedBuffer } from "node:buffer";
import type { SpawnSyncReturns } from "node:child_process";

/**
 * Answer the one question about a directory that Windows answers only through a
 * program: whether its names are case-sensitive.
 *
 * The product asks `fsutil` when no name in the directory settles it, so any
 * case with an empty directory can ask. A unit starts no program; it gets what
 * the program prints for a directory nobody changed. A case about the other
 * policy supplies the operation's own `caseSensitive` or `run` parameter.
 *
 * @param command Program the product would start.
 * @param args Its arguments.
 * @returns The finished command, or `undefined` for any other command.
 * @evidence contracts/common.md#principled-implementation The complete argument list identifies the read-only query, and the answer is the state in which NTFS creates a directory, so every unit thread sees one policy whatever the host is.
 * @evidence contracts/common.md#clear-and-simple-design One function serves the process guard and the authored launch owner; neither knows the sentence.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts The product's call, its result handling and its parser all run. Any other fsutil command is not answered.
 * @evidence contracts/common.md#meaningful-documentation States who asks, what is answered and how a case takes the other policy.
 * @evidence contracts/portability.md#os-neutral-implementation The answer is the English form of the Windows program and is the same on every host.
 * @evidence contracts/performance.md#efficient-algorithms Three comparisons precede one short string.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work The product keeps its own answers per unit of work; this function keeps none.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Nothing is retained or opened.
 */
export function answerDirectoryCaseQuery(
  command: unknown,
  args: unknown,
): SpawnSyncReturns<NonSharedBuffer> | undefined {
  if (
    command !== "fsutil.exe" ||
    !Array.isArray(args) ||
    args.length !== 3 ||
    args[0] !== "file" ||
    args[1] !== "queryCaseSensitiveInfo"
  )
    return undefined;
  const stdout = Buffer.from(
    `Case sensitive attribute on directory ${args[2]} is disabled.\r\n`,
  );
  const stderr = Buffer.alloc(0);
  return {
    output: [null, stdout, stderr],
    pid: 0,
    signal: null,
    status: 0,
    stderr,
    stdout,
  };
}
