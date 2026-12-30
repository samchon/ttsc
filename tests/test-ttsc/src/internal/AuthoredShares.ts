import path from "node:path";

/**
 * The answers of Windows for paths that lead to a network share, on every
 * system. A drive, a link or a share name stands for the place it leads to, and
 * a path below it is answered under that place. Names keep the case they were
 * asked in.
 */
export class AuthoredShares {
  /** Every path that was looked up, in order. */
  public readonly asked: string[] = [];

  /**
   * @param leads What each drive and link leads to.
   * @param refused Folders this user may not look up.
   */
  public constructor(
    private readonly leads: Readonly<Record<string, string>>,
    private readonly refused: readonly string[] = [],
  ) {}

  public readonly realpath = (location: string): string => {
    this.asked.push(location);
    if (this.refused.includes(location))
      throw Object.assign(new Error(`EPERM: ${location}`), { code: "EPERM" });
    let current = path.win32.resolve(location);
    for (;;) {
      const [from] = Object.keys(this.leads)
        .filter((candidate) => within(candidate, current))
        .sort((a, b) => b.length - a.length);
      if (from === undefined) return current;
      current = path.win32.join(
        this.leads[from]!,
        path.win32.relative(from, current),
      );
    }
  };
}

function within(directory: string, location: string): boolean {
  const parent = directory.toLowerCase().replace(/\\$/, "");
  const child = location.toLowerCase().replace(/\\$/, "");
  return child === parent || child.startsWith(parent + "\\");
}
