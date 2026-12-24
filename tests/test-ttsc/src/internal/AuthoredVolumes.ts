import path from "node:path";

/** The path rules of one system. */
type PathRules = typeof path;

/**
 * Drives that exist only in memory, for the rules that depend on which drive a
 * path leads to. A Windows layout then holds on every system. Names compare
 * without case under Windows rules, and a refusal carries the code the system
 * would give.
 */
export class AuthoredVolumes {
  private readonly entries = new Map<
    string,
    { spelling: string; target?: string; directory: boolean }
  >();
  private readonly refusals = new Map<string, string>();
  private created = 0;

  public constructor(
    public readonly path: PathRules,
    layout: {
      directories: readonly string[];
      files?: readonly string[];
      links?: Readonly<Record<string, string>>;
    },
  ) {
    for (const directory of layout.directories) this.author(directory);
    for (const file of layout.files ?? []) {
      this.author(path.dirname(file));
      this.entries.set(this.key(file), { spelling: file, directory: false });
    }
    for (const [link, target] of Object.entries(layout.links ?? {})) {
      this.author(path.dirname(link));
      this.entries.set(this.key(link), {
        spelling: link,
        target,
        directory: false,
      });
    }
  }

  /** Make a directory refuse every new entry with a system code. */
  public refuse(directory: string, code: string): this {
    this.refusals.set(this.key(directory), code);
    return this;
  }

  /** Every path that exists, in the order it came to be. */
  public list(): string[] {
    return [...this.entries.values()].map((entry) => entry.spelling);
  }

  public readonly realpath = (location: string): string => {
    const { root } = this.path.parse(location);
    let current = this.entry(root).spelling;
    for (const name of location.slice(root.length).split(this.path.sep)) {
      if (name === "") continue;
      const entry = this.entry(this.path.join(current, name));
      current =
        entry.target === undefined
          ? entry.spelling
          : this.realpath(entry.target);
    }
    return current;
  };

  public readonly isDirectory = (location: string): boolean =>
    this.entry(
      this.path.dirname(location) === location
        ? location
        : this.path.join(
            this.realpath(this.path.dirname(location)),
            this.path.basename(location),
          ),
    ).directory;

  public readonly leadsToDirectory = (location: string): boolean => {
    try {
      return this.isDirectory(this.realpath(location));
    } catch {
      return false;
    }
  };

  public readonly create = (location: string): void => {
    const parent = this.realpath(this.path.dirname(location));
    const physical = this.path.join(parent, this.path.basename(location));
    if (this.entries.has(this.key(physical))) throw failure("EEXIST", physical);
    const code = this.refusals.get(this.key(parent));
    if (code !== undefined) throw failure(code, physical);
    this.entries.set(this.key(physical), {
      spelling: physical,
      directory: true,
    });
  };

  public readonly createUnique = (prefix: string): string => {
    const location = `${prefix}${++this.created}`;
    this.create(location);
    return this.realpath(location);
  };

  public readonly remove = (location: string): void => {
    this.entry(location);
    this.entries.delete(this.key(location));
  };

  private author(directory: string): void {
    const parent = this.path.dirname(directory);
    if (parent !== directory) this.author(parent);
    if (!this.entries.has(this.key(directory)))
      this.entries.set(this.key(directory), {
        spelling: directory,
        directory: true,
      });
  }

  private entry(location: string) {
    const found = this.entries.get(this.key(location));
    if (found === undefined) throw failure("ENOENT", location);
    return found;
  }

  private key(location: string): string {
    return this.path.sep === "\\" ? location.toLowerCase() : location;
  }
}

function failure(code: string, location: string): NodeJS.ErrnoException {
  return Object.assign(new Error(`${code}: ${location}`), { code });
}
