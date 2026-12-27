/**
 * Match plugin and compiler declarations to the host inputs of one load.
 *
 * @param aliases Source declarations and their physical directories.
 * @param compiler The optional compiler declaration.
 * @param inputs Project inputs, including paths with unavailable witnesses.
 * @param realpaths The load fills these before its first watch publication.
 * @returns Missing observations and the roots to publish at each handoff.
 * @evidence contracts/common.md#principled-implementation Lexical declarations keep link changes observable while replacing their physical targets in the watch list.
 * @evidence contracts/common.md#clear-and-simple-design One declaration list informs both host observations and watch selection.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts Membership comes from the input paths even when the snapshot could not prove their contents.
 * @evidence contracts/common.md#meaningful-documentation The contract identifies the owner and timing of the target observations.
 * @evidence contracts/portability.md#os-neutral-implementation The loader supplies resolved spelling and physical identity. No case policy is assumed.
 * @evidence contracts/performance.md#efficient-algorithms Multiple declarations index the host inputs once. Each handoff sorts the final distinct roots once.
 * @evidence contracts/performance.md#reuse-equivalent-work Every handoff uses the same physical targets, first observed after the missing paths have been recorded.
 * @evidence contracts/performance.md#bound-retention-and-release-resources The load owns the lookup and all observed paths.
 */
export function pluginSourceDeclarations(
  aliases: ReadonlyMap<string, string>,
  compiler: string | undefined,
  inputs: readonly string[] | ReadonlySet<string>,
  realpaths: Readonly<Record<string, string | null>>,
): {
  unobserved: string[];
  watch(
    directories: readonly string[] | ReadonlySet<string>,
  ): readonly string[];
} {
  const declarations = [...aliases.keys()];
  if (compiler !== undefined && !aliases.has(compiler))
    declarations.push(compiler);
  const known =
    "has" in inputs || declarations.length <= 1 ? inputs : new Set(inputs);
  const unobserved = declarations.filter(
    (file) => !("has" in known ? known.has(file) : known.includes(file)),
  );
  let physical: Set<string> | undefined;
  return {
    unobserved,
    watch(directories) {
      if (declarations.length === 0)
        return "size" in directories ? [...directories].sort() : directories;
      if (physical === undefined) {
        physical = new Set();
        for (const file of declarations) {
          const target = realpaths[file];
          if (typeof target === "string") physical.add(target);
        }
      }
      const roots = new Set(declarations);
      for (const directory of directories)
        if (!physical.has(directory)) roots.add(directory);
      return [...roots].sort();
    },
  };
}
