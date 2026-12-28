import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { WatchInputChange } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchInputChange";
import { WatchTopology } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopology";
import { watchDirectoryThroughFsWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";
import {
  type IRecordedWatcher,
  deliverWatchEvent,
  recordWatchers,
  watchHears,
} from "../../../utils/src/RecordedWatchers";
import { TestProject } from "../../../utils/src/TestProject";

type Options = ConstructorParameters<typeof WatchTopology>[0];
type Members = NonNullable<ConstructorParameters<typeof WatchTopology>[5]>;

/**
 * The real watch of one project, whose file events and compiler members the
 * test authors.
 *
 * An error of the watch fails the case that caused it, unless the case takes
 * the errors itself.
 */
export class AuthoredTopology {
  /** Everything the watch reported, in order. */
  public readonly changes: WatchInputChange[] = [];

  /** The directories that the declared inputs are watched from. */
  public inputRoots: readonly string[] = [];

  /** Each told loss of a watch for declared inputs, by its directories. */
  public readonly unavailable: (readonly string[])[] = [];

  /** How often the watch asked to be read as a whole. */
  public topologyChanges = 0;

  /** The watch itself, for what this class has no word for. */
  public readonly topology: WatchTopology;

  /** Every watch it opened, in order, also those it closed since. */
  public readonly watchers: readonly IRecordedWatcher[];

  /** The directories whose watch it closed, once for each call. */
  public readonly closed: string[] = [];

  /**
   * @param root The directory of the project's `tsconfig.json`.
   * @param members Absolute files of a Program, as the compiler would list
   *   them.
   * @param options What differs from a project without positional files.
   * @param system What the system answers beside events.
   */
  public constructor(
    private readonly root: string,
    members: Members,
    options: Partial<Options> = {},
    private readonly system: {
      /**
       * What the system calls an edit: `rename`, as for a new or replaced file,
       * or `change`, as for a write in place.
       */
      event?: "change" | "rename";
      /** Throws where the system would refuse to watch the directory. */
      refuse?: (location: string) => void;
      /** Takes the errors that the watch tells. */
      report?: (location: string, error: unknown) => void;
    } = {},
  ) {
    const observed = recordWatchers((location, recursive, listener, open) => {
      system.refuse?.(location);
      const watcher = watchDirectoryThroughFsWatch(
        location,
        recursive,
        listener,
        open,
      );
      return {
        close: () => {
          this.closed.push(location);
          watcher.close();
        },
        on: (event, report) => watcher.on(event, report),
      };
    });
    this.watchers = observed.watchers;
    this.topology = new WatchTopology(
      {
        cwd: root,
        files: [],
        projectRoot: root,
        tsconfig: path.join(root, "tsconfig.json"),
        ...options,
      },
      {
        onError: (location, cause) => {
          if (system.report === undefined)
            throw new Error(`watch error on ${location}`, { cause });
          system.report(location, cause);
        },
        onInputChange: (change) => this.changes.push(change),
        onProjectInputWatchRoots: (roots) => {
          this.inputRoots = [...roots];
        },
        onProjectInputWatchUnavailable: (roots) => {
          this.unavailable.push([...roots]);
        },
        onTopologyChange: () => {
          ++this.topologyChanges;
        },
      },
      observed.openDirectoryWatch,
      observed.openFileWatch,
      fs.readdirSync,
      members,
    );
  }

  /** Declare the files and globs that a plugin reads. */
  public declare(files: string[], globs: string[] = []): void {
    this.topology.setProjectInputs({ root: this.root, files, globs });
  }

  /**
   * Write a file, tell every watch that hears of it, and wait for the answer.
   *
   * A directory that nobody watches yet is told by its parent, as the system
   * does when the directory is new.
   *
   * @param unwatched Whether it is right that nobody hears of the file. A file
   *   that should be reported leaves this out.
   * @returns What the watch reported since the write.
   */
  public async edit(
    file: string,
    text: string,
    unwatched: boolean = false,
  ): Promise<WatchInputChange[]> {
    const before = this.changes.length;
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text, "utf8");
    if (!this.deliver(file))
      assert.ok(unwatched, `no subscription covers ${file}`);
    await this.topology.whenIdle();
    return this.changes.slice(before);
  }

  /**
   * Edit a declared input, and require that a plugin is told of it: by its own
   * path, or by a new directory that holds it.
   */
  public async editInput(file: string, text: string): Promise<void> {
    const changes = await this.edit(file, text);
    assert.ok(
      changes.some(
        (change) =>
          change.kind === "project" &&
          change.path !== undefined &&
          isInside(file, change.path),
      ),
      `the edit of ${file} reported ${JSON.stringify(changes)}`,
    );
  }

  /**
   * Declare one file as an input, write it as a build does, and require that no
   * plugin is told of it. Nobody has to watch the place of an output.
   */
  public async passesOver(output: string): Promise<void> {
    this.declare([output]);
    const changes = await this.edit(output, "compiler product\n", true);
    assert.deepEqual(
      changes.filter((change) => change.kind === "project"),
      [],
      `${output} was not taken for an output`,
    );
  }

  /** End the watch, and require that it closed everything it had opened. */
  public close(): void {
    this.topology.close();
    assert.ok(
      this.watchers.every((watcher) => !watcher.active),
      "a watch stayed open",
    );
  }

  private deliver(file: string): boolean {
    let entry = TestProject.physicalPath(file);
    while (!this.watchers.some((watcher) => watchHears(watcher, entry))) {
      const parent = path.dirname(entry);
      if (parent === entry) return false;
      entry = parent;
    }
    deliverWatchEvent(this.watchers, entry, this.system.event ?? "rename");
    return true;
  }
}

/**
 * Whether a file is this place, or lies below it, by their physical names.
 *
 * `path.relative` would take two directories for one that differ in letter case
 * alone, and Windows can hold both.
 */
function isInside(file: string, place: string): boolean {
  const inner = TestProject.physicalPath(file);
  const outer = TestProject.physicalPath(place);
  return inner === outer || inner.startsWith(`${outer}${path.sep}`);
}
