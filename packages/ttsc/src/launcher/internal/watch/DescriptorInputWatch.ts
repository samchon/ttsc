import fs from "node:fs";

import { LateLoads } from "./LateLoads";
import { PlaceWatch } from "./PlaceWatch";
import { WatchFileSnapshot } from "./WatchFileSnapshot";
import type { watchDirectory } from "./watchDirectory";

/**
 * Watch the files that decided what the plugin descriptors answered
 * (samchon/ttsc#3937).
 *
 * A plugin load names what its descriptors read and what they list in
 * `hostInputs`, an absent file included (`follow`). An edit, an arrival or a
 * removal there can change the plugins, so each one asks for a build with a
 * fresh load.
 *
 * One descriptor can name more than a thousand files, so a name is compared by
 * its metadata, and no content is read when it is registered. The first
 * movement of a file reads it and is reported. A later one is reported only if
 * the content differs from what was read then. A descriptor that writes the
 * same bytes on every load would otherwise start builds without end.
 *
 * The load read its files before it named them. One that is new here and
 * changed after the load began is therefore reported at once
 * (samchon/ttsc#3903). A file that is gone by then is not, since a tool can
 * write, load and delete one of its own in every load. One it leaves behind
 * under another name each time looks like an edit, so only a few loads in a row
 * are answered that way (`LateLoads`). One it writes again under the same name
 * is reported whenever its content differs, and `AsyncWatchTopology` leaves
 * such a change to ever later builds.
 *
 * A POSIX path whose bytes are no UTF-8 has no string to name it by. It is not
 * followed here.
 *
 * @evidence contracts/common.md#principled-implementation The load supplies the names, and the present state of the filesystem decides whether one moved. An event only asks.
 * @evidence contracts/common.md#clear-and-simple-design This owner compares the inputs of descriptors. `PlaceWatch` hears them, and the topology passes on its own events.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No name is left out for its number or place. An entry that cannot be read decides nothing until it can.
 * @evidence contracts/common.md#meaningful-documentation The prose states what a load names, when a content is read, which path is not followed and which change during a load is not told.
 * @evidence contracts/portability.md#os-neutral-implementation Node reads metadata and link targets on every system. The change time is no part of a state, since another project that links the same file moves it. The topology compares times by the clock of this computer.
 * @evidence contracts/performance.md#efficient-algorithms One metadata lookup per name and round, one watch per directory, and one read per file that moved.
 * @evidence contracts/performance.md#reuse-equivalent-work An equal set of names keeps every watch and state without a lookup. Another set keeps the states of the names it shares with the last one.
 * @evidence contracts/performance.md#bound-retention-and-release-resources One state per name is kept, and one digest per file that moved. Both leave with the name, and close releases every watch.
 */
export class DescriptorInputWatch {
  /** What each file that moved held then, by its path. */
  private readonly digests = new Map<string, string>();
  /** Limits the builds asked for by files that change while they are loaded. */
  private readonly lateLoads = new LateLoads();
  private readonly places: PlaceWatch<Input>;

  /** Nothing is watched before the first `follow`. */
  public constructor(private readonly topology: Owner) {
    this.places = new PlaceWatch<Input>({
      hears: topology.hears,
      lookAgain: topology.lookAgain,
      moved: ({ path: location, state }) => {
        const now = stateOf(location);
        return now !== undefined && now !== state;
      },
      network: topology.network,
      onDue: topology.onDue,
      onError: topology.onError,
      onMoved: (moved, renew) => {
        const changed: string[] = [];
        for (const input of moved) {
          const location = input.path;
          // Taken before the content, so a later write moves it once more.
          const state = stateOf(location);
          renew(state === undefined ? input : { path: location, state });
          if (this.differs(location, state)) changed.push(location);
        }
        for (const location of changed) topology.onChange(location);
        return [];
      },
      openDirectoryWatch: topology.openDirectoryWatch,
    });
  }

  /**
   * Take the names the last plugin load reported, before the build reads on. A
   * name that is new is compared with its state of now, and reported if it
   * changed since the load began.
   *
   * @param inputs Absolute paths without repetition; none when no plugin is
   *   loaded.
   * @param since When that load began, before it read them.
   * @evidence contracts/common.md#principled-implementation A name that stays keeps the state it was last seen in, so a change nobody decided yet is still found. The state of a new one is taken before its time, so a change in between is found by either.
   * @evidence contracts/common.md#clear-and-simple-design One call per load carries every transition. A late change takes the path of every other one.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Only a set with the same names is taken as equal, and not while a watch is missing.
   * @evidence contracts/common.md#meaningful-documentation The prose states when to call it and what a new name is compared with.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The paths are kept as given.
   * @evidence contracts/performance.md#efficient-algorithms One pass over the names, and two metadata lookups for each new one. Only a changed one is read.
   * @evidence contracts/performance.md#reuse-equivalent-work An equal set ends after the comparison and touches no file.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A name that leaves takes its state, its digest and an unused watch along.
   */
  public follow(inputs: readonly string[], since: number): void {
    const held = new Map(
      this.places.places.map((input) => [input.path, input]),
    );
    if (
      held.size === inputs.length &&
      inputs.every((location) => held.has(location))
    ) {
      this.lateLoads.ask(false);
      if (this.places.incomplete) this.places.settle();
      return;
    }
    const late = new Set<string>();
    const next = inputs.map((location): Input => {
      const known = held.get(location);
      if (known !== undefined) return known;
      const state = stateOf(location);
      // What a folder holds moves its time, and is no part of its state.
      if (
        state !== undefined &&
        state !== "directory" &&
        this.topology.changedSince(location, since)
      )
        late.add(location);
      return { path: location, state };
    });
    this.places.expect(
      this.lateLoads.ask(late.size !== 0)
        ? next.map((input) =>
            late.has(input.path) ? { path: input.path, state: LATE } : input,
          )
        : next,
    );
    const named = new Set(inputs);
    for (const location of this.digests.keys())
      if (!named.has(location)) this.digests.delete(location);
    this.places.settle();
  }

  /**
   * Take an event of a directory the topology hears itself. The event stays
   * with its other owners, since an input can be a source too.
   *
   * @param location The entry it names, or none when the names were lost.
   * @param network Whether the entry lies on a network drive (`PlaceWatch`).
   * @evidence contracts/common.md#principled-implementation The event only asks the question the present state answers.
   * @evidence contracts/common.md#clear-and-simple-design `PlaceWatch` decides as for its own watchers.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Lost names ask every input.
   * @evidence contracts/common.md#meaningful-documentation The prose states why no event is taken away.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation `PlaceWatch` compares the names.
   * @evidence contracts/performance.md#efficient-algorithms Two lookups per event.
   * @evidence contracts/performance.md#reuse-equivalent-work The events of one turn share one decision.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public hear(location?: string, network?: boolean): void {
    this.places.hear(location, network);
  }

  /**
   * Whether an entry can be an input or lie on the way to one, so the topology
   * must not pass its event over.
   *
   * @evidence contracts/common.md#principled-implementation `PlaceWatch` answers from the index of the present inputs.
   * @evidence contracts/common.md#clear-and-simple-design The method passes a question on.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts A match claims no movement.
   * @evidence contracts/common.md#meaningful-documentation The summary states what the answer is for.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation `PlaceWatch` compares the names.
   * @evidence contracts/performance.md#efficient-algorithms Two lookups.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The method computes nothing itself.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public concerns(location: string): boolean {
    return this.places.concerns(location);
  }

  /**
   * Ask again if the topology gave up a directory it heard for the inputs.
   *
   * @evidence contracts/common.md#principled-implementation `PlaceWatch` knows which directories it left to the topology.
   * @evidence contracts/common.md#clear-and-simple-design The method passes a question on.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is claimed heard.
   * @evidence contracts/common.md#meaningful-documentation The summary states when to call it.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The topology answers for its own backend.
   * @evidence contracts/performance.md#efficient-algorithms One question per distinct directory.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work The method computes nothing itself.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public recheck(): void {
    this.places.recheck();
  }

  /**
   * Open again what failed and is not open.
   *
   * @returns Whether anything was closed.
   * @evidence contracts/common.md#principled-implementation `PlaceWatch` knows which of its watches failed and stayed closed.
   * @evidence contracts/common.md#clear-and-simple-design The topology asks its owners alike and keeps the delay itself.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Nothing is claimed open; the next question tells again.
   * @evidence contracts/common.md#meaningful-documentation The prose states the effect and the answer.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation The method passes a question on.
   * @evidence contracts/performance.md#efficient-algorithms It visits the failed directories, normally none.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each attempt asks the system anew.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Retains nothing.
   */
  public reopen(): boolean {
    return this.places.reopen();
  }

  /** Whether a watch failed and is not open. */
  public get incomplete(): boolean {
    return this.places.incomplete;
  }

  /** Whether an event still waits to be decided. */
  public get pending(): boolean {
    return this.places.pending;
  }

  /**
   * Close every watcher and decide nothing further.
   *
   * @evidence contracts/common.md#principled-implementation `PlaceWatch` ignores whatever arrives later.
   * @evidence contracts/common.md#clear-and-simple-design One call ends the owner's life.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Later events are ignored by state, not by timing.
   * @evidence contracts/common.md#meaningful-documentation The summary states both effects.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation Each backend closes its own handle.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One visit per watcher.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Closing happens once.
   * @evidence contracts/performance.md#bound-retention-and-release-resources Watchers, states and digests are released.
   */
  public close(): void {
    this.digests.clear();
    this.places.close();
  }

  /** Whether an input that moved holds something else than when it last did. */
  private differs(location: string, state: string | undefined): boolean {
    if (state === undefined) return false;
    const digest = state.startsWith("file:")
      ? WatchFileSnapshot.read(location).fingerprint
      : "";
    // An unreadable file and whatever is no file have nothing to compare.
    if (digest === "") {
      this.digests.delete(location);
      return true;
    }
    const same = this.digests.get(location) === digest;
    this.digests.set(location, digest);
    return !same;
  }
}

/** An input, with what stood there when it was last looked at. */
type Input = {
  readonly path: string;
  /** Undefined when the system refused to tell. */
  readonly state: string | undefined;
};

/** The state of an input that changed while it was loaded. No path has it. */
const LATE = "late";

/**
 * What stands at a path: nothing, a folder, a link with its target, or a file
 * with its identity, size and modification time. What a folder holds is no
 * part of it, since an input inside has a name of its own.
 *
 * @returns Undefined when the system refuses to tell, as for a network drive
 *   out of reach.
 */
function stateOf(location: string): string | undefined {
  try {
    const stats = fs.lstatSync(location, {
      bigint: true,
      throwIfNoEntry: false,
    });
    if (stats === undefined) return "";
    if (stats.isDirectory()) return "directory";
    if (stats.isSymbolicLink())
      return `link:${fs.readlinkSync(location, "base64")}`;
    return `file:${stats.dev}:${stats.ino}:${stats.size}:${stats.mtimeNs}`;
  } catch {
    return undefined;
  }
}

/** What the watch uses of the topology that owns it. */
type Owner = {
  /** Whether an entry itself changed at or after a time; false for none. */
  changedSince: (location: string, since: number) => boolean;
  /** Whether a directory's entries reach the topology now, asked per batch. */
  hears: () => (directory: string) => boolean;
  /** What `PlaceWatch` needs where an answer of the system can be old. */
  lookAgain?: (directory: string, look: () => void) => void;
  network?: (directory: string) => boolean;
  /** An input holds something else now. */
  onChange: (location: string) => void;
  /** Events are decided now, apart from any call of the owner. */
  onDue?: () => void;
  /** Something failed, told as `PlaceWatch` tells it. */
  onError: (error: unknown, cause?: "watch") => void;
  openDirectoryWatch: typeof watchDirectory;
};
