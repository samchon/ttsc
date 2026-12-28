import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ExperimentCommands } from "./ExperimentCommands.ts";

/** Packs the packages of the checkout and installs what was packed. */
export class ExperimentTarballs {
  private readonly root: string;
  private readonly directory: string;
  private readonly commands: ExperimentCommands;

  /** `root` is the checkout. */
  public constructor(root: string, commands: ExperimentCommands) {
    this.root = root;
    this.directory = path.join(root, "experimental", "tarballs");
    this.commands = commands;
  }

  /**
   * Packs each named folder of `packages` anew.
   *
   * All old tarballs go first, so a failed run leaves none that a later
   * `--skip-pack` would take for a new one.
   */
  public pack(names: readonly string[], build: boolean): void {
    if (build) this.commands.run("pnpm run build", this.root);
    fs.mkdirSync(this.directory, { recursive: true });
    for (const name of names) fs.rmSync(this.locate(name), { force: true });
    for (const name of names) this.packOne(name);
  }

  /** Installs `dependencies` of the registry and the named tarballs. */
  public install(
    directory: string,
    dependencies: readonly string[],
    names: readonly string[],
  ): void {
    this.commands.run(
      [
        "npm install",
        "--ignore-scripts",
        "--no-audit",
        "--no-fund",
        // Retry transient npm registry errors (ECONNRESET / 5xx mid-stream
        // resets) before failing the run. Default `--fetch-retries=2` was
        // not enough on macOS runners; bump to 5 with explicit timeouts.
        "--fetch-retries=5",
        "--fetch-retry-mintimeout=10000",
        "--fetch-retry-maxtimeout=60000",
        // Quoted, since cmd.exe drops the caret of a bare range.
        ...dependencies.map((specifier) => `"${specifier}"`),
        ...names.map((name) => `"${this.existing(name)}"`),
      ].join(" "),
      directory,
    );
  }

  private packOne(name: string): void {
    const source = path.join(this.root, "packages", name);
    assert(fs.existsSync(source), `${name} package must exist`);
    // Straight into the tarball directory, as the workflows pack: a tarball
    // packed into the package directory outlives the run there.
    const output = this.locate(name);
    const { stdout } = this.commands.run(
      `pnpm pack --json --out "${output}"`,
      source,
      "quiet",
    );
    this.commands.report(
      `packed ${name} -> ${path.relative(this.root, output)} (${ExperimentTarballs.fileCount(name, stdout)} files)`,
    );
    this.existing(name);
  }

  private static fileCount(name: string, summary: string): number {
    try {
      const { files } = JSON.parse(summary) as { files?: unknown };
      return Array.isArray(files) ? files.length : 0;
    } catch {
      throw new Error(`${name} package pack summary must be JSON`);
    }
  }

  private existing(name: string): string {
    const file = this.locate(name);
    assert(fs.existsSync(file), `${name}.tgz must exist`);
    return file;
  }

  private locate(name: string): string {
    return path.join(this.directory, `${name}.tgz`);
  }
}
