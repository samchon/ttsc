/**
 * Reconcile the lexical plugin and compiler declarations of one load with
 * the project host inputs already observed.
 *
 * @param aliases Source declarations and their physical directories.
 * @param compiler The optional compiler declaration.
 * @param inputs Project inputs, including paths with unavailable witnesses.
 * @param realpaths The load fills these before its first watch publication.
 * @returns Missing observations and the roots to publish at each handoff.
 *
 * @evidence contracts/common.md#principled-implementation Lexical declarations keep link changes observable while replacing their physical targets in the watch list.
 * @evidence contracts/common.md#clear-and-simple-design One declaration list informs both host observations and watch selection.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Membership comes from the input paths even when the snapshot could not prove their contents.
 * @evidence contracts/common.md#meaningful-documentation The contract identifies the owner and timing of the target observations.
 * @evidence contracts/portability.md#os-neutral-implementation The loader supplies resolved spelling and physical identity. No case policy is assumed.
 * @evidence contracts/performance.md#efficient-algorithms Watch roots are deduplicated before publication.
 * @evidence contracts/performance.md#reuse-equivalent-work Every handoff uses the declaration list of this load.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The load owns the lookup and all observed paths.
 */
export function pluginSourceDeclarations(
  aliases: ReadonlyMap<string, string>,
  compiler: string | undefined,
  inputs: readonly string[],
  realpaths: Readonly<Record<string, string | null>>,
): {
  unobserved: string[];
  watch(directories: readonly string[] | ReadonlySet<string>): readonly string[];
} {
  const declarations = [...aliases.keys()];
  if (compiler !== undefined) declarations.push(compiler);
  return {
    unobserved: declarations.filter((file) => !inputs.includes(file)),
    watch(directories) {
      const roots = "size" in directories ? [...directories].sort() : directories;
      if (declarations.length === 0) return roots;
      const physical = new Set(declarations.map((file) => realpaths[file]));
      return [
        ...new Set([
          ...roots.filter((directory) => !physical.has(directory)),
          ...declarations,
        ]),
      ].sort();
    },
  };
}
