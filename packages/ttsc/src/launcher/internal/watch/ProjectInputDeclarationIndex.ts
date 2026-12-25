import fs from "node:fs";
import path from "node:path";

import { appendItems } from "../../../internal/appendItems";
import { WatchPaths } from "./WatchPaths";

/**
 * The declared project inputs by path, so a named event finds the few it can
 * have moved without resolving the rest (#2148).
 *
 * A declaration is one exact file, reload file or reload directory; globs have
 * their own rules. Every spelling of it is indexed, folded to lower case, which
 * can select one too many on a case-sensitive filesystem and never one too few.
 * Selection only narrows: the caller still decides each selected declaration by
 * its filesystem identity.
 *
 * Each directory above a declaration keeps the physical owner it had when it
 * was last looked at, so an event that names only its parent still finds the
 * declarations below a directory that was replaced.
 *
 * @evidence contracts/common.md#principled-implementation Path containment and recorded directory owners select declarations; names the fold cannot represent are always selected.
 * @evidence contracts/common.md#clear-and-simple-design One path tree answers every event kind, and matching, fingerprints and watchers stay with the topology.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts An event whose path is a link or cannot be folded refuses to narrow instead of guessing.
 * @evidence contracts/common.md#meaningful-documentation The prose states what is indexed, the direction of any imprecision and why owners are kept.
 * @evidence contracts/portability.md#os-neutral-implementation Node resolves and splits native paths; folding is compensated by identity checks, and Windows short names stay outside the index.
 * @evidence contracts/performance.md#efficient-algorithms An event costs its own path's depth, the declared entries of the directory it names and the declarations below what moved.
 * @evidence contracts/performance.md#reuse-equivalent-work The tree stands until the declarations change, and known directory owners carry over to the next one.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One node per distinct declared path component; owners of directories no declaration lies below are dropped.
 */
export class ProjectInputDeclarationIndex {
  private readonly nodes = new Map<string, Node>();
  private readonly uncertain =
    new Set<ProjectInputDeclarationIndex.Declaration>();
  private readonly owners: Map<string, string>;

  /**
   * Index `declarations` and record the owner of each directory above them.
   *
   * @param declarations Every spelling of every exact declaration.
   * @param stat Metadata of a path, following links.
   * @param previous The index this one replaces, whose directory owners stand.
   */
  public constructor(
    declarations: Iterable<ProjectInputDeclarationIndex.Declaration>,
    private readonly stat: (location: string) => fs.BigIntStats | undefined,
    previous?: ProjectInputDeclarationIndex,
  ) {
    this.owners = previous?.owners ?? new Map();
    for (const declaration of declarations)
      this.add(declaration, declaration.path);
    for (const key of this.owners.keys())
      if (!this.nodes.get(key)?.children.size) this.owners.delete(key);
  }

  /**
   * Also find `declaration` under another spelling of its path.
   *
   * @evidence contracts/common.md#principled-implementation Every ancestor records the child that leads to the declaration, so an event on any of them can find it.
   * @evidence contracts/common.md#clear-and-simple-design One insertion serves the constructor and later spellings.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A spelling the fold cannot represent is always selected instead of being filed under a wrong key.
   * @evidence contracts/common.md#meaningful-documentation The comment names the second spelling as the purpose.
   * @evidence contracts/portability.md#os-neutral-implementation Native resolution and folding apply, and unfoldable names stay outside the tree.
   * @evidence contracts/performance.md#efficient-algorithms One node per path component.
   * @evidence contracts/performance.md#reuse-equivalent-work Known directory owners are kept, so an ancestor is asked for metadata once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Nodes grow with distinct declared path components and leave with the index.
   */
  public add(
    declaration: ProjectInputDeclarationIndex.Declaration,
    spelling: string,
  ): void {
    const resolved = path.resolve(spelling);
    if (!foldable(resolved)) {
      this.uncertain.add(declaration);
      return;
    }
    this.node(resolved).declarations.add(declaration);
    for (let location = resolved; ; ) {
      const parent = path.dirname(location);
      if (parent === location) return;
      const above = this.node(parent);
      above.children.add(location.toLowerCase());
      const key = parent.toLowerCase();
      if (!this.owners.has(key)) this.owners.set(key, this.owner(above));
      location = parent;
    }
  }

  /**
   * Whether `location` may itself be declared.
   *
   * @evidence contracts/common.md#principled-implementation A path outside the fold may be any uncertain declaration, so it answers yes while one exists.
   * @evidence contracts/common.md#clear-and-simple-design One lookup with one conservative branch.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Uncertainty is never answered as no.
   * @evidence contracts/common.md#meaningful-documentation The comment says "may", which is the direction of the imprecision.
   * @evidence contracts/portability.md#os-neutral-implementation Native resolution and the index fold identify the path.
   * @evidence contracts/performance.md#efficient-algorithms Constant lookup after resolving one path.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The predicate makes no reuse decision.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The predicate retains nothing.
   */
  public declares(location: string): boolean {
    const resolved = path.resolve(location);
    return foldable(resolved)
      ? (this.nodes.get(resolved.toLowerCase())?.declarations.size ?? 0) !== 0
      : this.uncertain.size !== 0;
  }

  /**
   * The declarations an event naming `changed` can have moved, or undefined
   * when the path does not tell.
   *
   * @param changed The path the event names.
   * @param content Whether the event reports content rather than an entry that
   *   appeared, left or was renamed. A directory's content is its immediate
   *   entries.
   * @param present Whether a reload directory existed when it was last matched;
   *   anything below an absent one can have brought it.
   * @evidence contracts/common.md#principled-implementation The path, its ancestors and what lies below it are the only places a filesystem event can have moved.
   * @evidence contracts/common.md#clear-and-simple-design Content and entry events share one selection and differ only in how far it reaches below.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A link or an unfoldable name returns undefined, and the caller examines every declaration.
   * @evidence contracts/common.md#meaningful-documentation The parameters define content, presence and the undefined answer.
   * @evidence contracts/portability.md#os-neutral-implementation Directory and link state come from the filesystem, not from the spelling of the path.
   * @evidence contracts/performance.md#efficient-algorithms The cost follows path depth, the entries of the named directory and the declarations below what moved.
   * @evidence contracts/performance.md#reuse-equivalent-work Declarations the event cannot have moved keep their recorded state.
   * @evidence contracts/performance.md#bound-retention-and-release-resources The returned set belongs to the caller.
   */
  public select(
    changed: string,
    content: boolean,
    present: (declaration: ProjectInputDeclarationIndex.Declaration) => boolean,
  ): Set<ProjectInputDeclarationIndex.Declaration> | undefined {
    const resolved = path.resolve(changed);
    if (!foldable(resolved) || isLink(resolved)) return undefined;
    const selected = new Set(this.uncertain);
    const key = resolved.toLowerCase();
    const directory = WatchPaths.isDirectory(resolved);
    if (!directory || !content) this.below(key, selected);
    else {
      for (const declaration of this.nodes.get(key)?.declarations ?? [])
        selected.add(declaration);
      this.replaced(key, selected);
    }
    const parent = path.dirname(key);
    for (let above = parent, last = key; above !== last; ) {
      for (const declaration of this.nodes.get(above)?.declarations ?? [])
        if (
          declaration.kind === "reload-directory" &&
          (above === parent || !present(declaration))
        )
          selected.add(declaration);
      last = above;
      above = path.dirname(above);
    }
    if (directory) {
      this.entries(key, selected);
      // A directory renamed away can be reported by the name that arrived.
      if (!content) this.entries(parent, selected);
    }
    return selected;
  }

  /**
   * Select the declared entries of one directory, and what lies below those
   * replaced.
   */
  private entries(
    directory: string,
    selected: Set<ProjectInputDeclarationIndex.Declaration>,
  ): void {
    for (const child of this.nodes.get(directory)?.children ?? []) {
      for (const declaration of this.nodes.get(child)!.declarations)
        selected.add(declaration);
      this.replaced(child, selected);
    }
  }

  /** Select what lies below `key` if another object stands there now. */
  private replaced(
    key: string,
    selected: Set<ProjectInputDeclarationIndex.Declaration>,
  ): void {
    const node = this.nodes.get(key);
    if (
      node !== undefined &&
      node.children.size !== 0 &&
      this.owners.get(key) !== this.owner(node)
    )
      this.below(key, selected);
  }

  /** Select everything at or below `key`, and look at its directories anew. */
  private below(
    key: string,
    selected: Set<ProjectInputDeclarationIndex.Declaration>,
  ): void {
    const pending = [key];
    for (
      let current = pending.pop();
      current !== undefined;
      current = pending.pop()
    ) {
      const node = this.nodes.get(current);
      if (node === undefined) continue;
      for (const declaration of node.declarations) selected.add(declaration);
      if (node.children.size === 0) continue;
      this.owners.set(current, this.owner(node));
      appendItems(pending, node.children);
    }
  }

  private node(location: string): Node {
    const key = location.toLowerCase();
    let node = this.nodes.get(key);
    if (node === undefined) {
      node = {
        children: new Set(),
        declarations: new Set(),
        spellings: new Set(),
      };
      this.nodes.set(key, node);
    }
    node.spellings.add(location);
    return node;
  }

  private owner(node: Node): string {
    return [...node.spellings]
      .map((location) => {
        const stats = this.stat(location);
        return stats === undefined ? "" : `${stats.dev}:${stats.ino}`;
      })
      .join("|");
  }
}

export namespace ProjectInputDeclarationIndex {
  /**
   * One spelling of one exact declared input.
   *
   * @evidence contracts/common.md#principled-implementation The kind decides which events concern the path, so it travels with it.
   * @evidence contracts/common.md#clear-and-simple-design Two fields identify a declaration.
   * @evidenceExclude contracts/common.md#prohibited-implementation-shortcuts The type executes nothing.
   * @evidence contracts/common.md#meaningful-documentation The prose separates a spelling from its declaration.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The type stores a path without interpreting it.
   * @evidenceExclude contracts/performance.md#efficient-algorithms The type executes no algorithm.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The type coordinates no reuse.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The type owns no resource.
   */
  export type Declaration = {
    readonly kind: "file" | "reload" | "reload-directory";
    readonly path: string;
  };
}

type Node = {
  children: Set<string>;
  declarations: Set<ProjectInputDeclarationIndex.Declaration>;
  spellings: Set<string>;
};

/**
 * Whether lower-casing a path keeps every spelling of it together. Other
 * letters fold differently per filesystem, and a Windows short name stands for
 * another name.
 */
function foldable(location: string): boolean {
  return (
    /^[\x00-\x7f]*$/.test(location) &&
    !(process.platform === "win32" && location.includes("~"))
  );
}

function isLink(location: string): boolean {
  try {
    return fs.lstatSync(location).isSymbolicLink();
  } catch {
    return false;
  }
}
