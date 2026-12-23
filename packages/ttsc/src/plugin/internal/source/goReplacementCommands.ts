import type { IPluginModuleReplaceDirectory } from "./IPluginModuleReplaceDirectory";

/**
 * The `go mod edit` commands that point each replacement at its directory.
 *
 * WARNING (samchon/ttsc#2815): one command takes any number of replacements. A
 * process for each of them made a module that replaces the compiler shims start
 * dozens, one after the other, before Go compiled anything. Only a command line
 * that would become too long is split.
 *
 * @param replacements The replacements, applied in this order.
 * @param limit Characters of replacements in one command. A Go launcher can be
 *   a Windows batch file, whose whole command line holds 8191.
 * @returns The arguments of each command, none without a replacement.
 * @evidence contracts/common.md#principled-implementation Go documents that the flag can be repeated and is applied in order, so one run equals the runs it replaces.
 * @evidence contracts/common.md#clear-and-simple-design One pass appends to the last command or begins the next.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Go still edits the manifest; a replacement longer than the limit gets a command of its own instead of being dropped.
 * @evidence contracts/common.md#meaningful-documentation The warning names the repetition, and the parameter the reason of the limit.
 * @evidence contracts/portability.md#os-neutral-implementation The limit holds for the shortest command line of the supported systems and is used on all of them.
 * @evidence contracts/performance.md#efficient-algorithms One visit of each replacement; the number of processes follows the length of their text.
 * @evidence contracts/performance.md#reuse-equivalent-work Replacements share the start of a process.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned arrays are the caller's.
 */
export function goReplacementCommands(
  replacements: readonly Pick<
    IPluginModuleReplaceDirectory,
    "directory" | "modulePath" | "version"
  >[],
  limit = 6_000,
): string[][] {
  const commands: string[][] = [];
  let length = Infinity;
  for (const { directory, modulePath, version } of replacements) {
    const old = version === undefined ? modulePath : `${modulePath}@${version}`;
    const flag = `-replace=${old}=${directory}`;
    if (length + flag.length > limit) {
      commands.push(["mod", "edit"]);
      length = 0;
    }
    commands.at(-1)!.push(flag);
    length += flag.length;
  }
  return commands;
}
