/**
 * The entry names that count in each reload directory, united over every
 * contributor that declared it.
 *
 * A directory one contributor needs whole counts whole, whatever the others
 * name there. Only names are kept: what an entry is belongs to whoever observes
 * the directory.
 *
 * @evidence contracts/common.md#principled-implementation Uniting names, and letting a whole declaration win, can only observe more than each contributor asked.
 * @evidence contracts/common.md#clear-and-simple-design One accumulator owns the rule; callers choose the key that identifies a directory.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts A directory without names is never narrowed to a guess about which entries matter.
 * @evidence contracts/common.md#meaningful-documentation The prose states the union rule and what is left to the observer.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation Keys and names are opaque here; no path is resolved or compared.
 * @evidence contracts/performance.md#efficient-algorithms Each name is hashed once when added and sorted once when published.
 * @evidence contracts/performance.md#reuse-equivalent-work Names several contributors share are kept once.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One set per declared directory, released with the accumulator.
 */
export class ReloadDirectoryEntries {
  private readonly names = new Map<string, Set<string> | undefined>();

  /**
   * Add one declaration.
   *
   * @param directory Key identifying the directory.
   * @param names Names that count there, or undefined when every entry does.
   * @evidence contracts/common.md#principled-implementation A whole declaration wins over names, and names only accumulate, so no contributor loses an entry it asked for.
   * @evidence contracts/common.md#clear-and-simple-design One method owns the union for every caller.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An undefined list is kept as whole rather than read as no names.
   * @evidence contracts/common.md#meaningful-documentation The parameters define the key and the meaning of undefined.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Keys and names are compared as given.
   * @evidence contracts/performance.md#efficient-algorithms One set insertion per name.
   * @evidence contracts/performance.md#reuse-equivalent-work A name several contributors declare is stored once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The set grows with the distinct names of one directory and is released with the accumulator.
   */
  public add(directory: string, names: Iterable<string> | undefined): void {
    const known = this.names.get(directory);
    if (
      names === undefined ||
      (known === undefined && this.names.has(directory))
    ) {
      this.names.set(directory, undefined);
      return;
    }
    const united = known ?? new Set<string>();
    for (const name of names) united.add(name);
    this.names.set(directory, united);
  }

  /**
   * The names that count in a directory, or undefined when every entry does.
   *
   * @evidence contracts/common.md#principled-implementation The answer is the stored union itself.
   * @evidence contracts/common.md#clear-and-simple-design One lookup behind a read-only view.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An undeclared directory answers as whole, which narrows nothing.
   * @evidence contracts/common.md#meaningful-documentation The comment defines undefined.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The key is opaque here.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Constant map lookup.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The lookup makes no reuse decision.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The view belongs to the accumulator and nothing is allocated.
   */
  public of(directory: string): ReadonlySet<string> | undefined {
    return this.names.get(directory);
  }

  /**
   * The snapshot member these names publish, keyed by the spelling `spell`
   * gives each directory, or nothing when every directory counts whole.
   *
   * @evidence contracts/common.md#principled-implementation Only directories with names are published, so an absent key keeps meaning whole.
   * @evidence contracts/common.md#clear-and-simple-design The caller owns the published spelling and the accumulator owns the order.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts No empty member is published to stand for whole directories.
   * @evidence contracts/common.md#meaningful-documentation The comment states the keying and the omitted case.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The caller supplies the published spelling.
   * @evidence contracts/performance.md#efficient-algorithms Names and directories are each sorted once.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Publication is a copy for one snapshot and shares no work.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The record belongs to the caller; the accumulator keeps no copy.
   */
  public publish(spell: (directory: string) => string): {
    reloadDirectoryEntries?: Readonly<Record<string, readonly string[]>>;
  } {
    const published = [...this.names]
      .flatMap(([directory, names]) =>
        names === undefined
          ? []
          : [[spell(directory), [...names].sort()] as const],
      )
      .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0));
    return published.length === 0
      ? {}
      : { reloadDirectoryEntries: Object.fromEntries(published) };
  }
}
