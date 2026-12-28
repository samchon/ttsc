import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { ArtifactFileStates } from "./ArtifactFileStates";
import { ArtifactPattern } from "./ArtifactPattern";
import type { IArtifactDirectory } from "./IArtifactDirectory";
import type { IArtifactInputs } from "./IArtifactInputs";

/**
 * The files and directories a published set was derived from, and their state.
 *
 * @evidence contracts/common.md#principled-implementation The publishers' own snapshots name the inputs, and the state of an input is its content or its absence.
 * @evidence contracts/common.md#clear-and-simple-design One owner reads the declared inputs and states them; whoever publishes or judges a set only compares.
 * @evidence contracts/common.md#prohibited-implementation-shortcuts No input is guessed, and an unreadable one is a failure rather than an absence.
 * @evidence contracts/common.md#meaningful-documentation Each function states what it reads and what it leaves to its caller.
 * @evidenceExclude contracts/portability.md#os-neutral-implementation The namespace groups its functions; those that reach the file system answer for it.
 * @evidenceExclude contracts/performance.md#efficient-algorithms Each function owns its work; the namespace groups them.
 * @evidenceExclude contracts/performance.md#reuse-equivalent-work statesOf owns the reuse of file hashes.
 * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources statesOf owns what is kept with the inputs.
 */
export namespace ArtifactInputs {
  /**
   * What each sidecar said its rules read, as one watch list.
   *
   * The `project-inputs` verb exists for exactly this question: `@ttsc/lint`
   * publishes it so a host can learn that a rule depends on files the Program
   * never loads. Its snapshot carries both halves of what is needed here — the
   * plugin's own configuration files, and the globs the rules declared — so a
   * configuration edit and a document edit are noticed by the same state rather
   * than by two mechanisms that could disagree.
   *
   * @param outputs Each sidecar's printed snapshot, or null where it printed
   *   none.
   * @evidence contracts/common.md#principled-implementation The sidecars' own snapshots name every input; a reload directory counts by the entries its producer names, or whole when it names none.
   * @evidence contracts/common.md#clear-and-simple-design One pass turns every snapshot into exact paths and directories to walk.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts An undecodable snapshot contributes nothing; no path is guessed for it.
   * @evidence contracts/common.md#meaningful-documentation Native prose explains the snapshot's halves, its base and the recursion and entry rules.
   * @evidence contracts/portability.md#os-neutral-implementation Node path operations resolve declared paths against the snapshot's own root.
   * @evidence contracts/performance.md#efficient-algorithms Declared paths are visited once and the merged lists sorted once; nothing is read here.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each publication decodes the snapshots it was given.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources The returned lists belong to the caller.
   */
  export function read(
    outputs: readonly (string | null)[],
    options: { cwd: string; tsconfig: string },
  ): IArtifactInputs {
    const files: string[] = [];
    const directories: IArtifactDirectory[] = [];
    for (const output of outputs) {
      if (output === null) continue;
      let snapshot: {
        root?: string;
        files?: string[];
        globs?: string[];
        reloadFiles?: string[];
        reloadDirectories?: string[];
        reloadDirectoryEntries?: Record<string, string[]>;
      } | null;
      try {
        snapshot = JSON.parse(output) as typeof snapshot;
      } catch {
        continue;
      }
      // A daemon's reply without a result reads as null: it named no input.
      if (snapshot === null) continue;
      // The snapshot names the base its own paths are relative to. It normalizes
      // them to absolute today, so this changes nothing now and is what keeps a
      // relative answer from being resolved against the wrong directory later —
      // silently, since a path that does not exist states itself absent and reads
      // as a project whose documents were all deleted.
      const base = snapshot.root ?? options.cwd;
      for (const file of [
        ...(snapshot.files ?? []),
        ...(snapshot.reloadFiles ?? []),
      ])
        files.push(ArtifactPattern.absolute(file, base));
      for (const pattern of snapshot.globs ?? []) {
        const directory = ArtifactPattern.watched(pattern, base);
        if (directory === null)
          files.push(ArtifactPattern.absolute(pattern, base));
        else directories.push(directory);
      }
      // A reload directory is a resolution anchor, not a content tree.
      // `@ttsc/lint` publishes the directories whose *immediate* topology decides
      // which rules load — a `node_modules` chain, a config directory — and the
      // LSP host watches exactly `<dir>/*` for that reason. Walking them
      // recursively both over-invalidates, restarting on any descendant edit, and
      // states the whole dependency tree before every graph request.
      // Where the sidecar names the entries a resolution tried, only those can
      // move it: a log file beside the config states nothing (#2146).
      for (const directory of snapshot.reloadDirectories ?? []) {
        const location = ArtifactPattern.absolute(directory, base);
        const names = snapshot.reloadDirectoryEntries?.[directory];
        if (names === undefined)
          directories.push({ path: location, recursive: false });
        else files.push(...names.map((name) => path.join(location, name)));
      }
    }
    // A directory named twice is walked once, and a recursive claim wins: two
    // patterns over one tree, one descending and one not, must not leave the
    // descending one's files unwatched because the other was seen first. For the
    // same reason an entry counts when either claim counts it.
    const merged = new Map<string, IArtifactDirectory>();
    for (const directory of directories) {
      const known = merged.get(directory.path);
      merged.set(
        directory.path,
        known === undefined
          ? directory
          : {
              path: directory.path,
              recursive: known.recursive || directory.recursive,
              ...(known.ends === undefined || directory.ends === undefined
                ? {}
                : { ends: [...new Set([...known.ends, ...directory.ends])] }),
            },
      );
    }
    return {
      directories: [...merged.values()].sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      ),
      files: [...new Set(files)].sort(),
    };
  }

  /**
   * The state of every input, as one comparable string.
   *
   * Files are hashed by content so same-size edits with restored modification
   * times remain observable; a caller that compares repeatedly passes the
   * states that keep a hash while the file's metadata stands for its bytes.
   * Directory membership is walked conservatively from declared roots, and
   * leaves out only the names that end as no declared pattern does; matching
   * remains the sidecar's responsibility.
   *
   * @evidence contracts/common.md#principled-implementation The fingerprint includes input paths and regular-file bytes; sorted records make enumeration order irrelevant while missing paths retain an explicit marker.
   * @evidence contracts/common.md#clear-and-simple-design File state and conservative directory traversal share one record representation before the final digest.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Unqualified metadata equality, hidden-directory skipping and arbitrary depth limits do not stand in for declared input identity.
   * @evidence contracts/common.md#meaningful-documentation Native prose states content hashing, conservative membership and sidecar ownership of actual matching.
   * @evidence contracts/performance.md#efficient-algorithms Cost is linear in watched regular-file bytes, or in the watched files whose passed states no longer stand for them, plus one listing per walked directory and O(N log N) record sorting; a recursive glob without a fixed end conservatively over-reads and may invalidate unrelated edits.
   * @evidence contracts/performance.md#reuse-equivalent-work Passed states reuse a file's hash across comparisons; without them this computes one validation identity.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources Synchronous reads close their descriptors internally, and the record array exists only for this computation; no historical fingerprint state is retained here.
   * @evidence contracts/portability.md#os-neutral-implementation Native stat, read and directory APIs handle platform paths; NUL-separated fields prevent filename ambiguity without shell serialization.
   */
  export function fingerprint(
    inputs: IArtifactInputs,
    hashes?: ArtifactFileStates,
  ): string {
    hashes?.begin();
    const parts: string[] = [];
    const states = new Map<string, string>();
    for (const file of inputs.files) parts.push(stateOf(file, states, hashes));
    for (const directory of inputs.directories)
      for (const entryToAppend of walkState(directory, states, hashes))
        parts.push(entryToAppend);
    parts.sort();
    return createHash("sha256").update(parts.join("\n")).digest("hex");
  }

  /**
   * The file states of one publication's inputs, made by whoever asks first,
   * and undefined for inputs without a file or directory.
   *
   * @evidence contracts/common.md#principled-implementation The states belong to the input list they were made for, so a list with other files never borrows a hash.
   * @evidence contracts/common.md#clear-and-simple-design One lookup serves the publication that fills the states and the checks that read them.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Without an input there is no device to mint a clock reference on, so none is minted elsewhere.
   * @evidence contracts/common.md#meaningful-documentation The headline states who makes the states and when there are none.
   * @evidenceExclude contracts/portability.md#os-neutral-implementation ArtifactFileStates owns the reading of native metadata.
   * @evidenceExclude contracts/performance.md#efficient-algorithms One map lookup.
   * @evidence contracts/performance.md#reuse-equivalent-work The hashes a publication read answer its first check.
   * @evidence contracts/performance.md#bound-retention-and-release-resources A weak map holds the states, so they go with their inputs.
   */
  export function statesOf(
    inputs: IArtifactInputs,
  ): ArtifactFileStates | undefined {
    const known = FILE_STATES.get(inputs);
    if (known !== undefined) return known;
    // Without an input there is no device to mint a clock reference on.
    const first = inputs.files[0] ?? inputs.directories[0]?.path;
    if (first === undefined) return undefined;
    const states = new ArtifactFileStates(path.dirname(first));
    FILE_STATES.set(inputs, states);
    return states;
  }

  /**
   * Whether an error says that a path is absent. A missing path is an input; an
   * existing one that cannot be read is a failure.
   *
   * @evidence contracts/common.md#principled-implementation ENOENT and ENOTDIR are the two ways a system reports that a path names nothing.
   * @evidence contracts/common.md#clear-and-simple-design One rule for every reader of an input.
   * @evidence contracts/common.md#prohibited-implementation-shortcuts Any other failure stays a failure and is not read as an absence.
   * @evidence contracts/common.md#meaningful-documentation The headline separates an absent path from an unreadable one.
   * @evidence contracts/portability.md#os-neutral-implementation Node reports the same two codes on every system.
   * @evidenceExclude contracts/performance.md#efficient-algorithms Two comparisons.
   * @evidenceExclude contracts/performance.md#reuse-equivalent-work Each error is judged once.
   * @evidenceExclude contracts/performance.md#bound-retention-and-release-resources It returns a boolean.
   */
  export function isMissing(error: unknown): boolean {
    return (
      typeof error === "object" &&
      error !== null &&
      "code" in error &&
      (error.code === "ENOENT" || error.code === "ENOTDIR")
    );
  }
}

/** The file states of each live publication, released with its inputs. */
const FILE_STATES = new WeakMap<IArtifactInputs, ArtifactFileStates>();

/**
 * A regular file's content identity, physical directory identity, or absence.
 *
 * The fields are joined on a character a path cannot contain. Separated by a
 * space, a file literally named `a 1 2` states the same string as a one-byte
 * file named `a`, and an edit to either would then read as no edit at all.
 */
function stateOf(
  file: string,
  states: Map<string, string>,
  hashes?: ArtifactFileStates,
): string {
  const existing = states.get(file);
  if (existing !== undefined) return existing;
  try {
    const stat = fs.statSync(file, { bigint: true });
    const identity = stat.isFile()
      ? (hashes?.hash(file, stat) ??
        createHash("sha256").update(fs.readFileSync(file)).digest("hex"))
      : stat.isDirectory()
        ? ["directory", fs.realpathSync.native(file)].join(SEPARATOR)
        : ["other", String(stat.size), String(stat.mtimeMs)].join(SEPARATOR);
    const state = [file, identity].join(SEPARATOR);
    states.set(file, state);
    return state;
  } catch (error) {
    if (!ArtifactInputs.isMissing(error)) throw error;
    const state = [file, "absent"].join(SEPARATOR);
    states.set(file, state);
    return state;
  }
}

/**
 * The character that joins fields a path could otherwise forge.
 *
 * Built rather than written literally: a source file carrying a raw NUL is one
 * Git classifies as binary, which exempts it from this repository's end-of-line
 * contract and leaves it with no textual diff for a reviewer.
 */
const SEPARATOR = String.fromCharCode(0);

/**
 * Every entry below `watched` that counts, stated.
 *
 * Descent follows the declared pattern rather than a guessed maximum depth or
 * excluded directory name. Symlink directories are followed with a physical
 * ancestor set so their declared contents are watched without creating cycles.
 *
 * A directory that does not exist states itself absent, which is what notices
 * one being created.
 */
function walkState(
  watched: IArtifactDirectory,
  inputStates: Map<string, string>,
  hashes?: ArtifactFileStates,
  ancestors: ReadonlySet<string> = new Set(),
): string[] {
  const directory = watched.path;
  const counts = (file: string): boolean =>
    watched.ends === undefined ||
    watched.ends.some((end) => ArtifactPattern.comparable(file).endsWith(end));
  let entries: fs.Dirent[];
  let physical: string;
  try {
    physical = fs.realpathSync.native(directory);
    if (ancestors.has(physical))
      return [stateOf(directory, inputStates, hashes)];
    entries = fs.readdirSync(directory, { withFileTypes: true });
  } catch (error) {
    if (!ArtifactInputs.isMissing(error)) throw error;
    return [stateOf(directory, inputStates, hashes)];
  }
  const nextAncestors = new Set(ancestors);
  nextAncestors.add(physical);
  const states: string[] = [];
  for (const entry of entries) {
    const child = path.join(directory, entry.name);
    let directoryEntry = entry.isDirectory();
    if (entry.isSymbolicLink()) {
      try {
        directoryEntry = fs.statSync(child).isDirectory();
      } catch (error) {
        if (!ArtifactInputs.isMissing(error)) throw error;
      }
    }
    if (directoryEntry && watched.recursive) {
      for (const entryToAppend of walkState(
        { ...watched, path: child },
        inputStates,
        hashes,
        nextAncestors,
      ))
        states.push(entryToAppend);
      continue;
    }
    if (counts(child)) states.push(stateOf(child, inputStates, hashes));
  }
  return states;
}
