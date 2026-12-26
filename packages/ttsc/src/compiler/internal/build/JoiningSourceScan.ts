import path from "node:path";

import type { ResidentCheckRequest } from "../ResidentCheckRequest";
import { SourceImports } from "../input/SourceImports";

/**
 * Tell before an emit whether the changes since the last one can bring a source
 * into the Program.
 *
 * The upstream compiler names its Program's files only after it wrote the
 * outputs, so a source of another package that joined was written without that
 * package's transforms first (samchon/ttsc#2585). A source joins through a move
 * of membership or resolution, which the watch calls an invalidation or names
 * by a path that is no member, or through a new import in an edited member.
 *
 * An import the source had at the last emit brings in nothing new. The same
 * text in a comment can turn into a real import, so a speculative match also
 * needs the same prefix through the last candidate (#3360). Of a source that
 * was not read yet, one that a member plainly answers does not either. Any
 * other import makes the caller list the Program, and is known from then on, as
 * long as the source stays a member and every emit reads its changes here. A
 * change that does not certify it names every edit makes all of them unknown,
 * since one that left unread could come back (samchon/ttsc#2848).
 *
 * @evidence contracts/common.md#principled-implementation Only a new import, or a change that is no edit of a member, can let a source join; both are read before the compiler writes.
 * @evidence contracts/common.md#clear-and-simple-design The scan answers one question; the plan lists and the compile's own report stays the last word.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An import nobody plainly answers is never taken for a harmless one.
 * @evidence contracts/common.md#meaningful-documentation The prose states both ways a source joins and what is remembered.
 * @evidence contracts/portability.md#os-neutral-implementation Changed paths and members are compared as native paths; another spelling of a member only lists once more.
 * @evidence contracts/performance.md#efficient-algorithms Only changed files are read. Only a new name or context needs a member index.
 * @evidence contracts/performance.md#reuse-equivalent-work The same imports in the same context ask nothing after a body edit.
 * @evidence contracts/performance.md#bound-retention-and-release-resources Each edited member keeps its imports and at most one prefix digest until an emit whose changes were not read here.
 */
export class JoiningSourceScan {
  private readonly known = new Map<
    string,
    { imports: ReadonlySet<string>; context?: string }
  >();

  /**
   * Whether the changes may bring in a source the known members lack.
   *
   * @param change What changed since the last emit; none after a first one.
   * @param members The files of the Program of the last emit.
   * @evidence contracts/common.md#principled-implementation Every changed member is read, so all of their imports are known when the next edit is compared.
   * @evidence contracts/common.md#clear-and-simple-design One pass over the changed paths decides.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A changed path that is no member, or cannot be read, counts as one that may.
   * @evidence contracts/common.md#meaningful-documentation The parameters state which emit each belongs to.
   * @evidence contracts/portability.md#os-neutral-implementation Paths are normalized before they are compared.
   * @evidence contracts/performance.md#efficient-algorithms One reading per changed member and at most one index.
   * @evidence contracts/performance.md#reuse-equivalent-work A known name skips lookup only while the evidence for its occurrence holds.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The index is dropped on return, and the imports of a source that is no member any more before the comparison.
   */
  public joins(
    change: ResidentCheckRequest | undefined,
    members: readonly string[],
  ): boolean {
    if (change?.complete !== true) this.forget();
    let joins = change?.invalidate === true;
    const changed = change?.changed ?? [];
    if (changed.length === 0) return joins;
    const named = new Set(members.map((file) => path.normalize(file)));
    // One that left may be edited unread before it returns.
    for (const file of this.known.keys())
      if (!named.has(file)) this.known.delete(file);
    const external = new Set(change!.external);
    let index: ReturnType<typeof SourceImports.index> | undefined;
    for (const file of changed) {
      if (!named.has(file)) {
        joins ||= !external.has(file);
        continue;
      }
      const source = SourceImports.read(file);
      joins ||= source.missing;
      const imports = new Set([
        ...source.bindings,
        ...source.effects,
        ...source.references,
      ]);
      // This scan has no per-file compiler options. The standard runtime
      // in references cannot account for the development entry (#3410).
      if (source.jsx)
        for (const name of source.jsx.dev) imports.add(name);
      const last = this.known.get(file);
      this.known.set(file, { imports, context: source.context });
      for (const specifier of imports) {
        if (joins) break;
        if (last?.context === source.context && last?.imports.has(specifier))
          continue;
        index ??= SourceImports.index(members);
        joins = !SourceImports.answered(index, specifier, file);
      }
    }
    return joins;
  }

  /**
   * Forget every import. Called for changes that may not name every edit, and
   * after an emit that took its changes without this scan reading them, or that
   * did not finish.
   *
   * @evidence contracts/common.md#principled-implementation Imports compared across an unread edit could hide one that came back.
   * @evidence contracts/common.md#clear-and-simple-design One call drops all.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is kept on the chance that it still holds.
   * @evidence contracts/common.md#meaningful-documentation The summary states when to call it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation It touches no path.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One clear.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work It ends reuse.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The kept imports are released.
   */
  public forget(): void {
    this.known.clear();
  }
}
