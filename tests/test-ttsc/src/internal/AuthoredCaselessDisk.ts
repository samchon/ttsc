import fs from "node:fs";
import path from "node:path";

import { WatchFileSnapshot } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchFileSnapshot";
import type { WatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";

/** What one topology is given to observe the disk with. */
type Surroundings = ConstructorParameters<typeof WatchTopology>;

/**
 * Real folders that ignore letter case on every system.
 *
 * Where the system's own disk does, a rename is the real one. Elsewhere the old
 * name stays beside the new one as a second link to the same file, so both
 * still open it, and the listings leave the old name out. A watch then observes
 * the same as on a disk without letter case: every spelling is found, and only
 * a listing tells the stored one.
 */
export class AuthoredCaselessDisk {
  /** Whether the system's own disk ignores letter case. */
  public readonly native: boolean;
  private readonly hidden = new Set<string>();
  private readonly read: string[] = [];

  /** @param root An existing folder whose name holds a letter. */
  public constructor(private readonly root: string) {
    const name = path.basename(root);
    this.native = fs.existsSync(
      path.join(
        path.dirname(root),
        name === name.toUpperCase() ? name.toLowerCase() : name.toUpperCase(),
      ),
    );
  }

  /** Let an entry be found under another letter case than it is stored in. */
  public alias(stored: string, spelling: string): void {
    if (this.native) return;
    this.copy(stored, spelling);
    this.hidden.add(spelling);
  }

  /** Give a file or a folder another letter case. */
  public rename(from: string, to: string): void {
    if (this.native) return fs.renameSync(from, to);
    if (!fs.existsSync(to)) this.copy(from, to);
    // A rename moves the change time of the entry, as setting its mode does.
    fs.chmodSync(to, fs.statSync(to).mode);
    this.hidden.add(from);
    this.hidden.delete(to);
  }

  /** The names a folder stores. */
  public readonly names = (directory: string): string[] =>
    this.entries(directory).map(({ name }) => name);

  /** How often a topology listed a folder since the last question. */
  public listed(directory: string): number {
    const count = this.read.filter((entry) => entry === directory).length;
    this.read.length = 0;
    return count;
  }

  /** The listing a topology reads its folders with. */
  public get readDirectory(): NonNullable<Surroundings[4]> {
    return ((
      directory: string,
      options?: { withFileTypes?: boolean },
    ): fs.Dirent[] | string[] =>
      options?.withFileTypes === true
        ? this.entries(directory)
        : this.names(directory)) as typeof fs.readdirSync;
  }

  /** The case policy a topology observes. */
  public readonly policy: NonNullable<Surroundings[6]> = () => () => false;

  /** The snapshots a topology takes, whose listings are counted. */
  public get snapshots(): NonNullable<Surroundings[7]> {
    return {
      ...WatchFileSnapshot,
      readEntries: (directory) => {
        this.read.push(directory);
        return this.entries(directory);
      },
    };
  }

  private entries(directory: string): fs.Dirent[] {
    return fs
      .readdirSync(directory, { withFileTypes: true })
      .filter(({ name }) => !this.hidden.has(path.join(directory, name)));
  }

  private copy(from: string, to: string): void {
    if (!fs.statSync(from).isDirectory()) return fs.linkSync(from, to);
    fs.mkdirSync(to);
    for (const name of this.names(from))
      this.copy(path.join(from, name), path.join(to, name));
  }
}
